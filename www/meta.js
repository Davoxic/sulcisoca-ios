"use strict";
/* ===== Rigiocabilità: mappa sputtanata, oggetti rari, pedine con abilità, achievement, versione =====
   Tutto quello che cambia il gioco dipende solo dal seed della partita e dalle opzioni (GAME_OPTS),
   così online / in LAN ogni dispositivo calcola esattamente la stessa cosa. */

let GAME_OPTS = { map: "normale", bonus: true };
const normOpts = (o) => ({ map: o && o.map === "random" ? "random" : "normale", bonus: !o || o.bonus !== false });

/* ---------------- vittorie (sbloccano la mappa sputtanata) ---------------- */
const winsCount = () => +(localStorage.getItem("sulcis_wins") || 0);
const mapUnlocked = () => winsCount() >= 1;

/* ---------------- mappa sputtanata ---------------- */
function randomLayout(seed) {
  const R = rng((seed ^ 0x5a17c3) >>> 0), ri = (n) => (R() * n) | 0;
  const free = new Set(); for (let n = 2; n < WIN0; n++) if (n !== HOME) free.add(n);
  const blocks = [];
  PERC.ospedali.forEach(() => blocks.push({ len: 2, t: "hosp" }));
  PERC.negozi.forEach(() => blocks.push({ len: 1, t: "shop" }));
  Object.entries(PERC.verdi).forEach(([ev, r]) => blocks.push({ len: r[1] - r[0] + 1, t: "green", ev }));
  Object.entries(PERC.eventi || {}).forEach(([, ev]) => blocks.push({ len: 1, t: "evento", ev }));
  blocks.sort((a, b) => b.len - a.len || ri(3) - 1);   // prima i blocchi lunghi (Rockettaro), poi il resto
  const L = { key: "random:" + seed, ospedali: [], negozi: [], verdi: {}, eventi: {}, gialle: [], ricche: [], tonnaraGialle: null };
  const fits = (s, len, gap) => { for (let k = -gap; k < len + gap; k++) { const n = s + k; if (k >= 0 && k < len ? !free.has(n) : n >= 2 && n < WIN0 && !free.has(n)) return false; } return true; };
  for (const b of blocks) {
    let s = -1;
    for (const gap of [1, 0]) { for (let tries = 0; tries < 600 && s < 0; tries++) { const c = 2 + ri(WIN0 - 2 - b.len); if (fits(c, b.len, gap)) s = c; } if (s >= 0) break; }
    if (s < 0) continue;   // (non succede: c'è spazio in abbondanza)
    for (let k = 0; k < b.len; k++) free.delete(s + k);
    if (b.t === "hosp") L.ospedali.push(s + 1);             // 2 caselle bianche attaccate: ingresso (+1 ❤️) e ospedale
    else if (b.t === "shop") L.negozi.push(s);
    else if (b.t === "green") L.verdi[b.ev] = [s, s + b.len - 1];
    else { L.eventi[s] = b.ev; if (b.ev === "vecchio") L.gialle.push(s); }   // il vecchio sta su una casella gialla
  }
  L.ospedali.sort((a, b) => a - b); L.negozi.sort((a, b) => a - b);
  const yellowP = PERC.gialle.length / (WIN0 - 2), rest = [...free];
  rest.forEach((n) => { if (R() < yellowP) L.gialle.push(n); });
  const blues = rest.filter((n) => !L.gialle.includes(n));
  for (let i = 0; i < (PERC.ricche || []).length && blues.length; i++) L.ricche.push(blues.splice(ri(blues.length), 1)[0]);
  const t = L.verdi.tonnara; if (t) L.tonnaraGialle = [Math.max(2, t[0] - 6), t[1] + 6];
  return L;
}
let boardObjs = [], boardLbls = [];
function setLayout(L) {   // ricostruisce il tabellone (caselle, edifici, emoji) con una nuova disposizione
  if (LAY && L.key === LAY.key) return;
  boardObjs.forEach((o) => scene.remove(o)); boardLbls.forEach((l) => removeDomLabel(l));
  discs.length = 0; floatersPit.length = 0;
  LAY = L; buildSquares();
  const before = new Set(scene.children), lb0 = new Set(domLabels);
  buildBoard3D();
  boardObjs = scene.children.filter((o) => !before.has(o)); boardLbls = domLabels.filter((l) => !lb0.has(l));
}
function rememberBoard(before, lb0) { boardObjs = scene.children.filter((o) => !before.has(o)); boardLbls = domLabels.filter((l) => !lb0.has(l)); }

/* animazione iniziale: la mappa vista dall'alto, le cose compaiono a caso velocissime e poi spariscono */
function mapIntro() {
  if (Q.fast) return;
  const old = $("#mapIntro"); if (old) old.remove();
  const wrap = document.createElement("div"); wrap.id = "mapIntro";
  wrap.innerHTML = `<div class="mi-t">🔀 MAPPA SPUTTANATA<br><small>ricordati dove sono le cose…</small></div><canvas></canvas>`;
  document.body.appendChild(wrap);
  const cv = wrap.querySelector("canvas"), W = (cv.width = innerWidth * devicePixelRatio), H = (cv.height = innerHeight * devicePixelRatio), c = cv.getContext("2d");
  const pts = []; for (let n = 1; n <= FINISH; n++) pts.push(SQ[n]); for (let k = 0; k < NCARL; k++) pts.push(SQ[CARL0 + k]);
  const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const top = H * 0.16, sc = Math.min((W * 0.9) / (x1 - x0), (H * 0.78) / (z1 - z0)), ox = (W - (x1 - x0) * sc) / 2, oz = top + (H - top - (z1 - z0) * sc) / 2;
  const P = (x, z) => [ox + (x - x0) * sc, oz + (z - z0) * sc];
  const icons = []; for (let n = 2; n <= FINISH; n++) { const s = SQ[n]; if (["hosp", "shop", "green"].includes(s.kind) || s.event) icons.push({ n, em: squareEmoji(n), t0: 0 }); }
  for (let i = icons.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [icons[i], icons[j]] = [icons[j], icons[i]]; }
  const REVEAL = 2600, HOLD = 1500, FADE = 700, t0 = performance.now(); icons.forEach((o, i) => (o.t0 = (i / icons.length) * REVEAL));
  const hex = (h) => "#" + h.toString(16).padStart(6, "0"), fs = Math.max(14, sc * 7);
  function draw(now) {
    const t = now - t0; if (!wrap.isConnected) return;
    c.fillStyle = "#1d4f6e"; c.fillRect(0, 0, W, H);
    c.fillStyle = "#6f8f45"; MAP.rings.forEach((ring) => { c.beginPath(); ring.forEach(([lo, la], i) => { const q = proj(lo, la), [x, y] = P(q.x, q.z); i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.fill(); });
    c.strokeStyle = "#e8d5a0"; c.lineWidth = Math.max(2, sc * 0.9); c.beginPath(); for (let n = 1; n <= FINISH; n++) { const [x, y] = P(SQ[n].x, SQ[n].z); n > 1 ? c.lineTo(x, y) : c.moveTo(x, y); } c.stroke();
    for (let n = 1; n <= FINISH; n++) { const [x, y] = P(SQ[n].x, SQ[n].z); c.fillStyle = hex(KIND_COLOR[SQ[n].kind] || 0x888888); c.beginPath(); c.arc(x, y, Math.max(2.5, sc * 1.4), 0, 7); c.fill(); }
    c.textAlign = "center"; c.textBaseline = "middle";
    icons.forEach((o) => { const k = (t - o.t0) / 220; if (k <= 0) return; const s = k < 1 ? 1 + Math.sin(k * Math.PI) * 0.8 : 1; const [x, y] = P(SQ[o.n].x, SQ[o.n].z); c.font = `${fs * s}px sans-serif`; c.fillText(o.em, x, y - fs * 0.55); });
    if (t > REVEAL + HOLD) wrap.style.opacity = String(Math.max(0, 1 - (t - REVEAL - HOLD) / FADE));
    if (t > REVEAL + HOLD + FADE) { wrap.remove(); return; }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
  if (typeof Sfx !== "undefined" && Sfx.whoosh) Sfx.whoosh();
}

/* ---------------- oggetti rari: ogni negozio ne ha uno diverso a ogni partita, e costano poco ---------------- */
const RARE = [
  { id: "seadas", nome: "Seadas al miele", tipo: "Aiuto", emoji: "🍯", prezzo: 1, bersaglio: "me", base: "cassola", testo: "Fritta e col miele: recuperi 1 ❤️." },
  { id: "fregola", nome: "Fregola con arselle", tipo: "Aiuto", emoji: "🥘", prezzo: 2, bersaglio: "me", base: "medikit", testo: "Ti rimette al mondo: torni a 2 ❤️." },
  { id: "mirto", nome: "Mirto della nonna", tipo: "Aiuto", emoji: "🫐", prezzo: 2, bersaglio: "me", base: "vento", testo: "Un bicchierino e voli: al prossimo tiro il dado vale doppio." },
  { id: "trattore", nome: "Trattore di zio Efisio", tipo: "Aiuto", emoji: "🚜", prezzo: 1, bersaglio: "me", base: "vespa", testo: "Lento ma inarrestabile: +4 caselle al prossimo tiro." },
  { id: "filu", nome: "Filu 'e ferru", tipo: "Aiuto", emoji: "🥃", prezzo: 2, bersaglio: "me", base: "bici", testo: "Ti scalda le gambe: +2 ai prossimi 3 tiri." },
  { id: "launeddas", nome: "Launeddas stonate", tipo: "Azione", emoji: "🎶", prezzo: 2, bersaglio: "giocatore", base: "frana", testo: "Gli suoni le launeddas sotto casa tutta la notte: il bersaglio salta il prossimo turno." },
  { id: "pecorino", nome: "Pecorino puzzolente", tipo: "Azione", emoji: "🧀", prezzo: 2, bersaglio: "giocatore", base: "tonno", testo: "Una forma intera in faccia: il bersaglio perde 1 ❤️." },
  { id: "cornetto", nome: "Cornetto portafortuna", tipo: "Contro", emoji: "🌶️", prezzo: 2, bersaglio: "contro", base: "santabarbara", testo: "Va nello slot salvezza: annulla un effetto subito da altri giocatori." },
  { id: "amuleto", nome: "Medaglietta di Sant'Antioco", tipo: "Passiva", emoji: "📿", prezzo: 2, bersaglio: "me", base: "ragno", testo: "Il santo veglia su di te: ti salva dal prossimo evento di zona." },
  { id: "gratta", nome: "Gratta e vinci", tipo: "Aiuto", emoji: "🎟️", prezzo: 1, bersaglio: "me", testo: "50%: vinci 5€. 50%: niente, hai buttato 1€." },
  { id: "bottarga", nome: "Bottarga di muggine", tipo: "Aiuto", emoji: "🐠", prezzo: 2, bersaglio: "me", base: "patatine", testo: "Oro di Cabras: +2 ai prossimi 2 tiri." },
];
RARE.forEach((r) => (r.dove = "raro"));
let rareShift = 0;
const strHash = (s) => { let h = 7; for (const ch of String(s)) h = (h * 31 + ch.codePointAt(0)) >>> 0; return h; };
function rareOffer(title) {   // l'oggetto raro di questo negozio in questa partita
  const a = RARE[(strHash(title) + rareShift) % RARE.length];
  return { id: "rare_" + a.id, a, n: 1, prezzo: a.prezzo, nome: "✨ " + a.nome + " <span class='rare'>RARO</span>", emoji: a.emoji, testo: a.testo, rare: true };
}

/* ---------------- pedine con abilità ---------------- */
const ABIL = {
  birra: "🍺 Sempre allegro: parti con +2€.",
  bottiglia: "🍾 Vetro spesso: il primo danno della partita non ti toglie cuori.",
  accendino: "🔥 Miccia corta: quando tiri un 8 fai +2 caselle.",
  carasau: "🫓 Scorta per il viaggio: se muori tieni metà dei soldi.",
  pesce: "🐟 Sa nuotare: il tonno in faccia non gli fa niente.",
  panino: "🥪 Pancia piena: nei negozi tutto costa 1€ in meno.",
  pecora: "🐑 Lana spessa: lo sconosciuto non riesce ad accoltellarti.",
  nuraghe: "🏰 Solido come la pietra: Marilena non riesce a spostarti.",
  fenicottero: "🦩 Zampe lunghe: un 1 al dado diventa 3.",
  coppola: "🧢 Amico del boss: a Narcao e Giba tutto costa 2€ in meno.",
};
const abil = (p, id) => !!(GAME_OPTS.bonus && p && p.pawn && p.pawn.id === id);
function priceFor(p, o, title) {
  let pr = o.prezzo;
  if (abil(p, "panino")) pr -= 1;
  if (abil(p, "coppola") && /Narcao|Giba/.test(title || "")) pr -= 2;
  return Math.max(o.prezzo > 0 ? 1 : 0, pr);
}

/* ---------------- achievement ---------------- */
const ACH = [
  ["vittoria", "🏆", "Prima vittoria", "Arriva primo a Gonnesa."],
  ["sputtanata", "🔀", "Cartografo ubriaco", "Vinci sulla mappa sputtanata."],
  ["immortale", "😇", "Immortale", "Vinci senza mai finire in ospedale."],
  ["alverde", "💸", "Al verde", "Arriva a Gonnesa con 0€."],
  ["demon", "😈", "Più forte del computer", "Vinci contro i bot in difficoltà Demon."],
  ["puro", "🧼", "Pedina e basta", "Vinci con le pedine senza abilità."],
  ["ricco", "🤑", "Portafoglio pieno", "Arriva a 10€."],
  ["rock", "🤘", "Fan del rock", "Applaudi il Rockettaro fino alla fine della canzone."],
  ["casa", "🏠", "Vai a casa!", "Fatti mandare a casa dal Rockettaro."],
  ["mare", "⛵", "Lupo di mare", "Prendi il traghetto per Carloforte."],
  ["caffe", "☕", "Il caffè più caro del mondo", "Paga il caffè al bar genovese."],
  ["spazzato", "🧹", "Spazzato via", "Fatti spingere indietro da Marilena."],
  ["pillone", "🚫", "Pillone", "Fai 3 volte di fila lo stesso numero."],
  ["lumaca", "🐌", "Husein Bolt", "Fai più di 20 caselle in un turno."],
  ["cagliari", "🏙️", "Benvenuto a Cagliari", "Finisci a Cagliari."],
  ["martire", "💀", "Martire", "Muori 3 volte nella stessa partita."],
  ["raro", "✨", "Occhio per le rarità", "Compra un oggetto raro."],
  ["cliente", "💊", "Cliente affezionato", "Compra qualcosa a Narcao o Giba."],
  ["zara", "🐕‍⬛", "Cane di merda", "Gioca la carta di Zara."],
  ["compagnia", "📶", "In compagnia", "Gioca una partita in multigiocatore."],
  ["pecore", "🐑", "Pastore", "Incontra il gregge di pecore."],
  ["collezione", "🃏", "Collezionista", "Raccogli 10 carte nella collezione."],
];
const achGot = () => { try { return JSON.parse(localStorage.getItem("sulcis_ach") || "{}"); } catch (e) { return {}; } };
function ach(p, id) {   // sblocca un achievement (solo per i giocatori di questo dispositivo)
  if (Q.fast) return;
  if (p && (p.cpu || !mine(p))) return;
  const got = achGot(); if (got[id]) return;
  const a = ACH.find((x) => x[0] === id); if (!a) return;
  got[id] = Date.now(); localStorage.setItem("sulcis_ach", JSON.stringify(got));
  setTimeout(() => { achToast(a); if (typeof Sfx !== "undefined" && Sfx.chime) Sfx.chime(); }, 600);
  if (typeof log === "function") log(`🏅 Achievement sbloccato: ${a[1]} ${a[2]}`);
}
function achToast(a) {
  const el = document.createElement("div"); el.className = "achpop"; el.innerHTML = `<b>🏅 Achievement sbloccato!</b><br>${a[1]} ${esc(a[2])}`;
  document.body.appendChild(el); setTimeout(() => el.classList.add("out"), 3200); setTimeout(() => el.remove(), 3800);
}
function showAchievements() {
  const got = achGot(), n = ACH.filter((a) => got[a[0]]).length;
  modal(`<h2>🏅 Achievement (${n}/${ACH.length})</h2><p class="help" style="margin:0 0 6px">Vittorie: <b>${winsCount()}</b> · Mappa sputtanata: ${mapUnlocked() ? "🔓 sbloccata" : "🔒 vinci 1 partita per sbloccarla"}</p>
    <div class="achlist">${ACH.map((a) => `<div class="ach ${got[a[0]] ? "on" : ""}"><b>${got[a[0]] ? a[1] : "🔒"}</b><span><b>${esc(a[2])}</b><br><small>${esc(a[3])}</small></span></div>`).join("")}</div>`, "Chiudi");
}
function gameWon(p) {   // chiamata quando qualcuno arriva primo a Gonnesa
  if (Q.fast || p.cpu || !mine(p)) return;
  localStorage.setItem("sulcis_wins", String(winsCount() + 1));
  ach(p, "vittoria");
  if (GAME_OPTS.map === "random") ach(p, "sputtanata");
  if (!p.deaths) ach(p, "immortale");
  if (!GAME_OPTS.bonus) ach(p, "puro");
  if (!Net.online && difficulty === "demon") ach(p, "demon");
}

/* ---------------- inizio partita ---------------- */
function metaBegin(cfg) {   // chiamata da beginGame prima di creare le pedine
  GAME_OPTS = normOpts(cfg.opts);
  setLayout(GAME_OPTS.map === "random" ? randomLayout(cfg.seed) : defaultLayout());
  rareShift = (cfg.seed >>> 3) % RARE.length;
}
function metaAfterPlayers() {   // chiamata da beginGame dopo aver creato le pedine
  players.forEach((p) => { p.deaths = 0; p.glass = abil(p, "bottiglia") ? 1 : 0; if (abil(p, "birra")) p.money += 2; });
  if (Net.online) players.forEach((p) => ach(p, "compagnia"));
  if (GAME_OPTS.map === "random") mapIntro();
}

/* ---------------- dati e versione ---------------- */
function metaInit() {
  RARE.forEach((r) => { if (!AZ.find((a) => a.id === r.id)) AZ.push(r); });
  if (collection.size >= 10) ach(null, "collezione");
  const v = $("#appVer");
  if (v) { v.textContent = "SulcisOca · versione web"; if (Native.ok) Native.call("version").then((r) => { if (r && r.version) v.textContent = `SulcisOca v${r.version} · ${r.os || ""}`; }); }
}
