"use strict";
/* ===== Multigiocatore locale (LAN) =====
   Un telefono fa da "host": l'app apre un piccolo server HTTP (porta 8080) che serve il gioco agli altri
   dispositivi della stessa rete Wi-Fi. La logica del server (lobby, turni, azioni: la stessa del server del PC)
   gira qui, in JavaScript, nella pagina dell'host; la parte nativa (Android/iOS) si limita a ricevere le
   richieste HTTP e a passarle a LanServer.req(), poi rimanda indietro la risposta.
   L'host stesso usa LanServer.handle() direttamente, senza passare dalla rete. */

/* ---------- ponte verso la parte nativa dell'app ---------- */
const Native = (() => {
  let seq = 0; const cbs = {};
  const android = window.SulcisNative, ios = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.native;
  window.__nativeCb = (id, res) => { const f = cbs[id]; delete cbs[id]; if (f) f(typeof res === "string" ? JSON.parse(res) : res); };
  return {
    get ok() { return !!(android || ios); },
    call(cmd, args = {}) {
      const id = ++seq, msg = JSON.stringify({ id, cmd, ...args });
      return new Promise((res) => {
        cbs[id] = res;
        try { if (android) android.post(msg); else if (ios) ios.postMessage(msg); else { delete cbs[id]; res({ error: "solo nell'app" }); } }
        catch (e) { delete cbs[id]; res({ error: String(e) }); }
      });
    },
    send(cmd, args = {}) { const msg = JSON.stringify({ id: 0, cmd, ...args }); try { if (android) android.post(msg); else if (ios) ios.postMessage(msg); } catch (e) {} },
  };
})();

const LAN_PORT = 8080;   // gli altri (anche senza app) aprono http://IP-dell-host:8080
const LanServer = (() => {
  const STALE = 20, WATCHDOG = 60, SKIP_CD = 90, MAXP = 6;
  let lobbies = {}, seen = {}, waiters = [], janitor = null;
  const now = () => Date.now() / 1000;
  const pawnIds = () => PAWNS.map((w) => w.id);
  const newId = () => { let i; do { i = Array.from({ length: 4 }, () => "abcdefghjkmnpqrstuvwxyz23456789"[(Math.random() * 31) | 0]).join(""); } while (lobbies[i]); return i; };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const snapshot = (lb) => ({ id: lb.id, name: lb.name, mode: lb.mode, host: lb.host, state: lb.state, opts: clone(lb.opts || {}), players: clone(lb.players) });
  function wake(lb) {
    const keep = [];
    for (const w of waiters) { if (w.lid === lb.id && (lb.events.length > w.since || lb.closed)) { clearTimeout(w.timer); w.done(); } else keep.push(w); }
    waiters = keep;
  }
  function push(lb, type, data = {}) {
    if (!["skipvote", "lobby", "ready"].includes(type)) lb.sv = [];
    lb.events.push({ n: lb.events.length, type, t: Math.round(now() * 100) / 100, ...data });
    wake(lb);
  }
  function pushTurn(lb, n, state, cur, skip = false) {
    lb.turn = { n, state, cur, t: now() }; lb.rdy = null;
    const seenAdm = state && typeof state === "object" && state.admN !== undefined ? state.admN : -1;
    const adm = lb.events.filter((e) => e.type === "adm" && e.n > seenAdm).map((e) => ({ n: e.n, cmd: e.cmd }));
    push(lb, "turn", { tn: n, state, cur, skip, adm, owners: lb.players.map((p) => p.cid || null), cpus: lb.players.map((p) => !!p.cpu) });
  }
  function serverSkip(lb) {
    const t = lb.turn; if (!t) return;
    let st = t.state; const n = lb.players.length;
    const fin = st ? st.players.map((p) => !!p.finished) : lb.players.map(() => false);
    let cur = t.cur;
    for (let k = 0; k < n; k++) { cur = (cur + 1) % n; if (!fin[cur]) break; }
    if (st) { st = { ...st, cur }; }
    pushTurn(lb, t.n + 1, st, cur, true);
  }
  const pushLobby = (lb) => push(lb, "lobby", { lobby: snapshot(lb) });
  const find = (lb, cid) => lb.players.findIndex((p) => p.cid === cid);
  function removeClient(lb, cid, why = "stale") {
    const i = find(lb, cid); if (i < 0) return;
    if (lb.state === "open") {
      lb.players.splice(i, 1);
      if (lb.host === cid) { const h = lb.players.find((p) => !p.cpu); if (h) lb.host = h.cid; }
      if (!lb.players.some((p) => !p.cpu)) { lb.closed = true; push(lb, "closed"); delete lobbies[lb.id]; return; }
      pushLobby(lb);
    } else {
      const p = lb.players[i]; p.cpu = true; p.ex = true; p.cid = null;
      push(lb, "cpu", { pi: i, why });
      if (!lb.players.some((q) => !q.cpu)) lb.emptySince = now();
    }
  }
  function tick() {
    const t = now();
    for (const lb of Object.values(lobbies)) {
      try {
        if (lb.state === "playing" && lb.emptySince && !lb.players.some((p) => !p.cpu) && t - lb.emptySince > 600) { delete lobbies[lb.id]; push(lb, "closed"); continue; }
        if (lb.state === "playing" && lb.events.length && t - lb.events[lb.events.length - 1].t > WATCHDOG && lb.players.some((p) => p.cid && t - (seen[p.cid] || 0) < STALE)) serverSkip(lb);
        for (const p of [...lb.players]) if (p.cid && t - (seen[p.cid] === undefined ? t : seen[p.cid]) > STALE) removeClient(lb, p.cid);
      } catch (e) { console.error("lan janitor", e); }
    }
  }
  const R = (body, status = 200) => ({ status, body });

  function poll(q) {
    const lid = q.id || "", since = +q.since || 0, cid = q.cid || "";
    seen[cid] = now();
    const answer = () => {
      const lb = lobbies[lid];
      if (!lb) return R({ closed: true, events: [], next: since });
      if (lb.events.length > since) {
        let evs = lb.events.slice(since);
        if (since === 0 && lb.state === "playing") {
          let k = -1; lb.events.forEach((e, j) => { if (e.type === "turn") k = j; });
          const st = lb.events.findIndex((e) => e.type === "start");
          if (st >= 0 && k > st) evs = [...lb.events.slice(0, st + 1), ...lb.events.slice(k)];
        }
        return R({ events: evs, next: lb.events.length, now: now() });
      }
      return null;
    };
    const a = answer(); if (a) return Promise.resolve(a);
    return new Promise((res) => {
      const w = { lid, since, done: () => res(answer() || R({ events: [], next: since })) };
      w.timer = setTimeout(() => { waiters = waiters.filter((x) => x !== w); seen[cid] = now(); res(R({ events: [], next: since })); }, 10000);
      waiters.push(w);
    });
  }

  function post(op, d) {
    const cid = String(d.cid || "").slice(0, 16);
    if (!cid) return R({ error: "cid mancante" }, 400);
    seen[cid] = now();
    const PW = pawnIds();
    if (op === "/api/state") return R({ ok: true });
    if (op === "/api/create") {
      for (const l of Object.values(lobbies)) removeClient(l, cid);
      const lid = newId();
      const lb = { id: lid, name: String(d.lname || "Lobby").slice(0, 24), mode: ["rapida", "normale"].includes(d.mode) ? d.mode : "normale", host: cid, state: "open", players: [], events: [], seed: 0 };
      lb.players.push({ cid, name: String(d.name || "Giocatore").slice(0, 14), pawn: PW.includes(d.pawn) ? d.pawn : "random", ready: false, cpu: false });
      lobbies[lid] = lb; pushLobby(lb);
      return R({ id: lid });
    }
    const lb = lobbies[String(d.id || "")];
    if (!lb) return R({ error: "Lobby inesistente" }, 404);
    const i = find(lb, cid);
    if (op === "/api/join") {
      if (i < 0 && (d.rejoin || lb.state !== "open")) return R({ error: lb.state !== "open" ? "Partita già iniziata" : "Non sei più nella lobby" }, 409);
      if (i < 0) {
        if (lb.players.length >= MAXP) return R({ error: "Lobby piena" }, 409);
        for (const l of Object.values(lobbies)) if (l !== lb) removeClient(l, cid);
        const pw = PW.includes(d.pawn) && !lb.players.some((q) => q.pawn === d.pawn) ? d.pawn : "random";
        lb.players.push({ cid, name: String(d.name || "Giocatore").slice(0, 14), pawn: pw, ready: false, cpu: false });
        pushLobby(lb);
      }
      return R({ id: lb.id });
    }
    if (op === "/api/skipvote") {
      if (lb.state !== "playing") return R({ error: "?" }, 400);
      const meI = lb.players.findIndex((p) => p.cid === cid && !p.cpu);
      if (meI < 0) return R({ error: "Non sei un giocatore" }, 403);
      let sv = lb.sv;
      if (!sv || Array.isArray(sv) || !sv.open) {
        if (d.yes === false) return R({ ok: true });
        const left = SKIP_CD - (now() - (lb.svT || 0));
        if (left > 0) return R({ error: "cooldown", left: Math.floor(left) + 1 }, 429);
        lb.svT = now();
        sv = lb.sv = { open: true, yes: [cid], by: meI };
        push(lb, "skipvote", { ph: "start", by: meI, n: 1 });
      } else {
        if (d.yes === false) { lb.sv = []; push(lb, "skipvote", { ph: "no", by: meI }); return R({ ok: true }); }
        if (!sv.yes.includes(cid)) sv.yes.push(cid);
      }
      const humans = lb.players.filter((p) => !p.cpu && p.cid).map((p) => p.cid);
      sv = lb.sv;
      if (humans.every((c) => sv.yes.includes(c))) serverSkip(lb);
      else push(lb, "skipvote", { ph: "yes", by: meI, n: humans.filter((c) => sv.yes.includes(c)).length, need: humans.length });
      return R({ ok: true });
    }
    if (op === "/api/ready") {
      if (lb.state !== "playing" || i < 0) return R({ ok: true });
      const seq = parseInt(d.seq, 10) || 0;
      let rd = lb.rdy;
      if (!rd || rd.seq < seq) rd = lb.rdy = { seq, c: [], done: false };
      if (rd.seq !== seq || rd.done) return R({ ok: true });
      if (!rd.c.includes(cid)) rd.c.push(cid);
      const humans = lb.players.filter((p) => !p.cpu && p.cid).map((p) => p.cid);
      if (humans.every((c) => rd.c.includes(c))) { rd.done = true; push(lb, "ready", { seq }); }
      return R({ ok: true });
    }
    if (op === "/api/endturn") {
      const t = lb.turn;
      if (lb.state !== "playing" || i < 0 || !t) return R({ ok: true });
      const n = parseInt(d.tn, 10), cur = parseInt(d.cur, 10), st = d.state;
      if (n !== t.n || !st || typeof st !== "object" || !(cur >= 0 && cur < lb.players.length)) return R({ ok: true, stale: true });
      pushTurn(lb, n + 1, st, cur);
      return R({ ok: true });
    }
    if (op === "/api/kick") {
      const k = parseInt(d.pi, 10);
      if (i < 0 || !(k >= 0 && k < lb.players.length) || lb.players[k].cpu || lb.players[k].cid === cid) return R({ error: "?" }, 400);
      removeClient(lb, lb.players[k].cid, "kick");
      return R({ ok: true });
    }
    if (op === "/api/takeover") {
      if (lb.state !== "playing") return R({ error: "La partita non è in corso" }, 409);
      const nm = String(d.name || "").trim().toLowerCase();
      let k = -1; const pk = parseInt(d.pi, 10);
      if (pk >= 0 && pk < lb.players.length && lb.players[pk].ex && lb.players[pk].name.trim().toLowerCase() === nm) k = pk;
      if (k < 0) k = lb.players.findIndex((p) => p.name.trim().toLowerCase() === nm && (!p.cpu || p.ex));
      if (k < 0) return R({ error: "Nessun giocatore umano con questo nome in questa partita" }, 404);
      for (const l of Object.values(lobbies)) if (l !== lb) removeClient(l, cid);
      const other = lb.players.findIndex((q, j) => j !== k && q.cid === cid && !q.cpu);
      if (other >= 0) return R({ error: "Questo dispositivo controlla già " + lb.players[other].name }, 409);
      const p = lb.players[k]; p.cid = cid; p.cpu = false; p.ex = false; delete lb.emptySince;
      push(lb, "own", { pi: k, owner: cid });
      return R({ ok: true, pi: k });
    }
    if (op === "/api/leave") { removeClient(lb, cid); return R({ ok: true }); }
    if (op === "/api/update") {
      if (lb.state !== "open") return R({ error: "in corso" }, 409);
      if (i >= 0) {
        const p = lb.players[i];
        if ("name" in d) p.name = String(d.name).slice(0, 14) || p.name;
        if ("pawn" in d) { const pw = d.pawn; if (pw === "random" || (PW.includes(pw) && !lb.players.some((q, k) => k !== i && q.pawn === pw))) p.pawn = pw; }
        if ("ready" in d) p.ready = !!d.ready;
      }
      if (lb.host === cid) {
        if (["rapida", "normale"].includes(d.mode)) lb.mode = d.mode;
        if (d.opts && typeof d.opts === "object") lb.opts = { map: d.opts.map === "random" ? "random" : "normale", bonus: d.opts.bonus !== false };
        if (d.addcpu && lb.players.length < MAXP) { const n = lb.players.filter((q) => q.cpu).length + 1; lb.players.push({ cid: null, name: "CPU " + n, pawn: "random", ready: true, cpu: true }); }
        if ("removecpu" in d) { const k = parseInt(d.removecpu, 10); if (k >= 0 && k < lb.players.length && lb.players[k].cpu) lb.players.splice(k, 1); }
      }
      pushLobby(lb);
      return R({ ok: true });
    }
    if (op === "/api/start") {
      if (lb.host !== cid || lb.state !== "open") return R({ error: "Solo l'host può iniziare" }, 403);
      if (lb.players.length < 2) return R({ error: "Servono almeno 2 giocatori" }, 400);
      if (lb.players.some((p) => !p.ready && !p.cpu && p.cid !== cid)) return R({ error: "Non tutti sono pronti" }, 400);
      const free = PW.filter((w) => !lb.players.some((p) => p.pawn === w)).sort(() => Math.random() - 0.5);
      for (const p of lb.players) if (p.pawn === "random") p.pawn = free.pop() || PW[(Math.random() * PW.length) | 0];
      lb.state = "playing"; lb.seed = 1 + Math.floor(Math.random() * (2 ** 31 - 1));
      push(lb, "start", { seed: lb.seed, mode: lb.mode, opts: lb.opts || { map: "normale", bonus: true }, players: lb.players.map((p) => ({ name: p.name, pawn: p.pawn, cpu: p.cpu, owner: p.cid })) });
      pushTurn(lb, 1, null, 0);
      return R({ ok: true });
    }
    if (op === "/api/act") {
      if (lb.state !== "playing" || i < 0) return R({ error: "non in partita" }, 409);
      const pi = parseInt(d.pi, 10);
      if (!(pi >= 0 && pi < lb.players.length) || lb.players[pi].cid !== cid) return R({ error: "non è il tuo giocatore" }, 403);
      const t = lb.turn;
      if (t && d.tn !== undefined && d.tn !== null && d.tn !== t.n) return R({ ok: true, old: true });
      const aid = String(d.aid || "").slice(0, 40);
      if (aid) { const sa = lb.aids || (lb.aids = []); if (sa.includes(aid)) return R({ ok: true, dup: true }); sa.push(aid); if (sa.length > 300) sa.splice(0, sa.length - 300); }
      push(lb, "act", { pi, k: d.k, v: d.v, tn: t ? t.n : null });
      return R({ ok: true });
    }
    return R({ error: "?" }, 404);
  }

  async function handle(method, path, query, body) {
    try {
      if (method === "GET") {
        if (path === "/api/lanhello") { const l = Object.values(lobbies)[0]; return R({ sulcis: "lan", name: l ? l.name : "", n: l ? l.players.length : 0, max: MAXP, state: l ? l.state : "" }); }
        if (path === "/api/music") return R(["music/main-menu.mp3"]);
        if (path === "/api/lobbies") return R(Object.values(lobbies).map((l) => ({ id: l.id, name: l.name, mode: l.mode, state: l.state, n: l.players.length, max: MAXP, host: (l.players.find((p) => p.cid === l.host) || {}).name || "?" })));
        if (path === "/api/poll") return await poll(query || {});
        return R({ error: "?" }, 404);
      }
      return post(path, body || {});
    } catch (e) { console.error("lan", e); return R({ error: String(e) }, 500); }
  }

  return {
    get running() { return !!janitor; },
    start() { if (!janitor) janitor = setInterval(tick, 5000); },
    stop() { clearInterval(janitor); janitor = null; for (const lb of Object.values(lobbies)) { lb.closed = true; push(lb, "closed"); } lobbies = {}; for (const w of waiters) { clearTimeout(w.timer); w.done(); } waiters = []; },
    handle,
    /** richiesta arrivata dalla rete (chiamata dalla parte nativa) */
    async req(rid, method, path, qs, bodyStr) {
      let body = {}; try { body = bodyStr ? JSON.parse(bodyStr) : {}; } catch (e) {}
      const q = Object.fromEntries(new URLSearchParams(qs || ""));
      const r = await handle(method, path, q, body);
      Native.send("lanReply", { rid, status: r.status, body: JSON.stringify(r.body) });
    },
  };
})();
window.LanServer = LanServer;   // la parte nativa (Android/iOS) chiama window.LanServer.req: una "const" globale non sta su window
