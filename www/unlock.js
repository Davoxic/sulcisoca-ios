"use strict";
/* ===== Codice segreto (lucchetto nella home) =====
   Di base ci sono Marilena e il Rockettaro; con il codice "unlock" tornano Angelica e Simone Spada.
   Le pagine delle partite LAN (servite da un altro telefono) ricevono le impostazioni nell'indirizzo (#u=1&n=nome&av=avatar). */
(function () {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.has("u")) localStorage.setItem("sulcis_unlock", h.get("u") === "1" ? "1" : "0");
  if (h.get("n")) localStorage.setItem("sulcis_name", h.get("n"));
  if (h.get("av")) localStorage.setItem("sulcis_avatar", h.get("av"));
  if (h.get("home")) sessionStorage.setItem("sulcis_home", h.get("home"));
})();
const UNLOCK = localStorage.getItem("sulcis_unlock") === "1";
const NM_RULES = [[/MARILENA/g, "ANGELICA"], [/Marilena/g, "Angelica"], [/\b([Ii]l|del|al|dal) Rockettaro\b/g, (m, a) => ({ il: "", Il: "", del: "di ", al: "a ", dal: "da " }[a]) + "Simone Spada"], [/Rockettaro/g, "Simone"]];
function NMX(s) { if (!UNLOCK || typeof s !== "string") return s; for (const [re, to] of NM_RULES) s = s.replace(re, to); return s; }
if (UNLOCK) {
  const fix = (n) => { if (n.nodeType === 3) { if (/Marilena|MARILENA|Rockettaro/.test(n.data)) n.data = NMX(n.data); } else if (n.nodeType === 1 && n.tagName !== "SCRIPT") { const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT); let t; while ((t = w.nextNode())) fix(t); for (const el of n.querySelectorAll ? n.querySelectorAll("[title]") : []) el.title = NMX(el.title); } };
  new MutationObserver((ms) => { for (const m of ms) { if (m.type === "characterData") fix(m.target); else m.addedNodes.forEach(fix); } })
    .observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  addEventListener("DOMContentLoaded", () => fix(document.body));
}
