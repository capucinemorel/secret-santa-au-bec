// Suite de tests exécutée dans la vraie page (WebKit) par tests/run-tests.swift.
// Les prénoms utilisés ici sont fictifs et génériques.
const SS = window.SecretSanta;
const log = [];
let failures = 0;
const check = (cond, msg) => { if (!cond) { failures++; log.push('ÉCHEC : ' + msg); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fakeNames = (n) => Array.from({ length: n }, (_, i) => 'Invité ' + (i + 1));

// ---------- 1. Algorithme de tirage ----------
let trials = 0;
for (let n = 3; n <= 15; n++) {
  for (let t = 0; t < 1000; t++) {
    const names = fakeNames(n);
    const a = SS.makeAssignments(names);
    trials++;
    const givers = Object.keys(a);
    const receivers = Object.values(a);
    check(givers.length === n, `n=${n} : ${givers.length} donneurs`);
    check(givers.every((g) => a[g] !== g), `n=${n} : quelqu'un se tire soi-même`);
    check(new Set(receivers).size === n && receivers.every((r) => names.includes(r)), `n=${n} : chacun n'est pas tiré exactement une fois`);
    // boucle unique
    let cur = names[0], steps = 0;
    do { cur = a[cur]; steps++; } while (cur !== names[0] && steps <= n);
    check(steps === n, `n=${n} : pas une boucle unique`);
  }
}
check((() => { try { SS.makeAssignments(['A', 'B']); return false; } catch (e) { return true; } })(), 'refuse moins de 3 invités');
// Uniformité grossière : sur 3000 tirages à 4, chaque attribution possible de « Invité 1 » apparaît ~1/3.
{
  const counts = {};
  for (let i = 0; i < 3000; i++) { const r = SS.makeAssignments(fakeNames(4))['Invité 1']; counts[r] = (counts[r] || 0) + 1; }
  check(Object.keys(counts).length === 3 && Object.values(counts).every((c) => c > 850 && c < 1150), 'répartition déséquilibrée ' + JSON.stringify(counts));
}
log.push(`Algorithme : ${trials} tirages testés (3 à 15 invités).`);

// ---------- 2. Encodage / décodage du lien ----------
const sets = [
  fakeNames(3), fakeNames(15),
  ['Écho', 'Invité Ö', 'Alpha-Bêta', 'Gamma Delta', 'Ñandú 🎄'],
];
let encodeCount = 0;
for (const names of sets) {
  for (let rep = 0; rep < 4; rep++) {
    const a = SS.makeAssignments(names);
    const token = await SS.encodeDraw('Groupe test', names, a);
    encodeCount++;
    check(/^[A-Za-z0-9_-]+$/.test(token), 'jeton non compatible URL');
    const raw = new TextDecoder().decode(SS.fromB64u(token));
    const json = JSON.parse(raw);
    // Les attributions ne doivent pas apparaître en clair : les chiffrés ne contiennent aucun prénom
    check(json.c.every((c) => names.every((n) => !c.includes(n))), 'prénom visible dans les données chiffrées');
    check(!('a' in json) && Object.keys(json).sort().join() === 'c,g,l,s,v', 'champs inattendus dans le jeton');
    const draw = SS.decodeDraw(token);
    check(draw.label === 'Groupe test', 'libellé perdu');
    for (const n of names) {
      const got = await SS.decryptFor(draw, n);
      check(got === a[n], `déchiffrement incorrect pour ${n}`);
    }
    // une clé dérivée d'un autre prénom ne déchiffre pas
    const fake = { ...draw, names: draw.names.map((n, i) => (i === 0 ? n + 'x' : n)) };
    let refused = false;
    try { await SS.decryptFor(fake, fake.names[0]); } catch (e) { refused = true; }
    check(refused, 'déchiffrement accepté avec un mauvais prénom');
  }
}
for (const bad of ['', 'abc', '%%%', SS.toB64u(new TextEncoder().encode('{"v":1}')), SS.toB64u(new TextEncoder().encode('{"v":1,"s":"AA","g":["a","b"],"c":["x","y"]}'))]) {
  let thrown = false;
  try { SS.decodeDraw(bad); } catch (e) { thrown = true; }
  check(thrown, 'jeton invalide accepté : ' + bad);
}
log.push(`Lien : ${encodeCount} tirages encodés puis décodés pour chaque invité.`);

// ---------- 3. Parcours invité complet ----------
const $ = (s) => document.querySelector(s);
const names = ['Invité A', 'Invité É', 'Invitée Ï', 'Invité D'];
const a = SS.makeAssignments(names);
const token = await SS.encodeDraw('Famille', names, a);
localStorage.clear();
location.hash = '#t=' + token;
await sleep(200);
check(!$('#guest').hidden && $('#hint').hidden, 'le panneau invité ne s\'affiche pas');
const pills = [...document.querySelectorAll('#guestPills .pill')].map((p) => p.textContent);
check(pills.length === 4 && names.every((n) => pills.includes(n)), 'pastilles incorrectes');
[...document.querySelectorAll('#guestPills .pill')].find((p) => p.textContent === 'Invitée Ï').click();
check(!$('[data-step="confirm"]').hidden && $('#confirmName').textContent === 'Invitée Ï', 'confirmation absente');
$('#confirmYes').click();
check(!$('[data-step="draw"]').hidden, 'bouton de tirage absent');
$('#drawBtn').click();
await sleep(1500);
check(!$('#stage').hidden && $('#stage').classList.contains('play'), 'animation non lancée');
check($('#targetName').textContent === a['Invitée Ï'], 'mauvais nom révélé');
await sleep(5000);
check(getComputedStyle($('.stage-secret')).opacity === '1', 'message « Chut » non visible à la fin');
const saved = JSON.parse(localStorage.getItem('ssab.result.' + SS.decodeDraw(token).id));
check(saved && saved.me === 'Invitée Ï' && saved.target === a['Invitée Ï'], 'résultat non mémorisé');
// réouverture : résultat direct, sans animation
location.hash = '';
await sleep(100);
check(!$('#hint').hidden, 'message d\'accueil absent sans tirage');
location.hash = '#t=' + token;
await sleep(150);
check($('#stage').classList.contains('done') && !$('#stage').classList.contains('play'), 'la réouverture rejoue l\'animation');
check($('#guest').hidden, 'le choix du prénom réapparaît à la réouverture');
$('#replayBtn').click();
check($('#stage').classList.contains('play'), '« Revoir l\'animation » inactif');
location.hash = '#t=abc';
await sleep(100);
check(!$('#invalid').hidden, 'lien abîmé non signalé');
location.hash = '';
await sleep(100);
log.push('Parcours invité : sélection, confirmation, animation, mémorisation, réouverture OK.');

// ---------- 4. Espace organisateur ----------
localStorage.clear(); sessionStorage.clear();
$('#gearBtn').click();
check(!$('#loginModal').hidden, 'fenêtre de connexion absente');
$('#loginKey').value = 'mauvaise';
$('#loginForm').requestSubmit();
await sleep(150);
check(!$('#loginError').hidden && $('#admin').hidden, 'mauvaise clé acceptée');
$('#loginKey').value = window.__ADMIN_KEY__;
$('#loginForm').requestSubmit();
await sleep(150);
check(!$('#admin').hidden, 'bonne clé refusée');
for (let i = 1; i <= 11; i++) { $('#newConfigName').value = 'Groupe ' + i; $('#newConfigForm').requestSubmit(); }
const cfgs = JSON.parse(localStorage.getItem('ssab.configs')).configs;
check(cfgs.length === 10, 'limite de 10 configurations non respectée (' + cfgs.length + ')');
$('#configName').value = 'Collègues'; $('#renameForm').requestSubmit();
check(JSON.parse(localStorage.getItem('ssab.configs')).configs.some((c) => c.name === 'Collègues'), 'renommage échoué');
$('#deleteConfigBtn').click(); await sleep(50); $('#askOk').click(); await sleep(50);
check(JSON.parse(localStorage.getItem('ssab.configs')).configs.length === 9, 'suppression échouée');
for (const g of ['Testeur A', 'Testeur B']) { $('#newGuestName').value = g; $('#addGuestForm').requestSubmit(); }
check($('#generateBtn').disabled, 'tirage possible avec 2 invités');
$('#newGuestName').value = '  testeur a '; $('#addGuestForm').requestSubmit();
check(!$('#guestError').hidden, 'doublon accepté');
for (const g of ['Testeur Ç', 'Testeur D']) { $('#newGuestName').value = g; $('#addGuestForm').requestSubmit(); }
const inp = $('#guestList li:nth-child(2) input'); inp.value = 'Testeur Bis'; inp.dispatchEvent(new Event('change'));
check([...document.querySelectorAll('#guestList input')].map((i) => i.value).join() === 'Testeur A,Testeur Bis,Testeur Ç,Testeur D', 'modification d\'invité échouée');
document.querySelector('#guestList li:nth-child(4) .icon-btn').click();
check(document.querySelectorAll('#guestList li').length === 3, 'suppression d\'invité échouée');
check(!$('#generateBtn').disabled, 'tirage impossible avec 3 invités');
$('#generateBtn').click();
await sleep(1500);
const link = $('#shareLink').value;
check(!$('#drawResult').hidden && link.includes('#t='), 'lien non généré');
check(['Testeur A', 'Testeur Bis', 'Testeur Ç'].every((n) => !decodeURIComponent(link).includes(n)), 'prénom en clair dans l\'URL (hors base64)');
check($('#assignBox').hidden, 'attributions affichées automatiquement');
$('#revealBtn').click();
check(!$('#assignBox').hidden && $('#assignList').classList.contains('blurred'), 'attributions non floutées');
const cfgNow = JSON.parse(localStorage.getItem('ssab.configs')).configs.find((c) => c.draw);
const d2 = SS.decodeDraw(link.split('#t=')[1]);
for (const n of ['Testeur A', 'Testeur Bis', 'Testeur Ç']) check((await SS.decryptFor(d2, n)) === cfgNow.draw.assignments[n], 'lien admin incohérent pour ' + n);
log.push('Espace organisateur : clé, 10 configurations max, renommage, suppression, invités, doublons, tirage, lien OK.');

localStorage.clear(); sessionStorage.clear();
return JSON.stringify({ failures, log });
