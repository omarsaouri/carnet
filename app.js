import { controler } from "./regles.js";
import { Hub } from "./hub.js";
import { classer, composer, estTicket, etatConnu, lireProjets, lireTicket, suite } from "./ticket.js";

const $ = (id) => document.getElementById(id);
const CLES = { compte: "carnet.compte", cache: "carnet.cache", attente: "carnet.attente", brouillon: "carnet.brouillon" };
const CHAMPS = ["titre", "projet", "type", "priorite", "description"];

function lireCle(cle, defaut) {
  try {
    return JSON.parse(localStorage.getItem(cle)) ?? defaut;
  } catch {
    return defaut;
  }
}
const garder = (cle, valeur) => localStorage.setItem(cle, JSON.stringify(valeur));

let hub = null;
let dernier = null; // { genre: "ok" | "erreur", texte, heure }
let enCours = false;
let cache = null; // dernier état lu ; la copie sur l'appareil ne sert qu'à la prochaine ouverture
let affiche = ""; // ce que montre la page : la refaire à l'identique gênerait la lecture
let rappel = 0;
let tentative = 0; // connexion en cours de vérification ; ouvrir() l'annule

function garderCache(etat) {
  cache = etat;
  try {
    garder(CLES.cache, etat);
  } catch {
    localStorage.removeItem(CLES.cache); // place insuffisante : il faudra relire à la prochaine ouverture
  }
}

// ---------- affichage ----------

function el(nom, attributs = {}, ...enfants) {
  const e = Object.assign(document.createElement(nom), attributs);
  e.append(...enfants);
  return e;
}

function enLigne(texte) {
  // `code` et [texte](https://…), le reste tel quel : jamais de HTML venant d'un fichier
  return texte.split(/(`[^`]+`|\[[^\]]+\]\(https:\/\/[^\s)]+\))/).filter(Boolean).map((m) => {
    if (/^`.+`$/.test(m)) return el("code", { textContent: m.slice(1, -1) });
    const lien = /^\[([^\]]+)\]\((https:[^)]+)\)$/.exec(m);
    return lien ? el("a", { textContent: lien[1], href: lien[2], target: "_blank", rel: "noopener" }) : m;
  });
}

function corps(texte) {
  const blocs = [];
  let liste = null, paragraphe = null, code = null;
  for (const ligne of texte.split("\n")) {
    if (ligne.startsWith("```")) {
      if (code) code = null;
      else blocs.push((code = el("pre")));
      liste = paragraphe = null;
    } else if (code) {
      code.append(`${ligne}\n`);
    } else if (/^#{1,6} /.test(ligne)) {
      blocs.push(el("h3", {}, ...enLigne(ligne.replace(/^#+ /, ""))));
      liste = paragraphe = null;
    } else if (/^\s*([-*]|\d+\.) /.test(ligne)) {
      if (!liste) blocs.push((liste = el("ul")));
      liste.append(el("li", {}, ...enLigne(ligne.replace(/^\s*([-*]|\d+\.) /, ""))));
      paragraphe = null;
    } else if (!ligne.trim()) {
      liste = paragraphe = null;
    } else if (liste) {
      liste.lastChild.append(" ", ...enLigne(ligne.trim()));
    } else if (paragraphe) {
      paragraphe.append(" ", ...enLigne(ligne.trim()));
    } else {
      blocs.push((paragraphe = el("p", {}, ...enLigne(ligne.trim()))));
    }
  }
  return blocs;
}

const NOMS_TYPES = { bug: "bug", feature: "nouveauté", improvement: "amélioration" };

function ligneTicket(t, ouverts) {
  const infos = [t.projet, NOMS_TYPES[t.type] ?? t.type, t.priorite === "haute" ? "priorité haute" : "",
    t.attente || etatConnu(t.etat) ? "" : `état « ${t.etat || "absent"} »`].filter(Boolean).join(", ");
  const d = el("details", { className: "ticket", open: ouverts.has(t.chemin) },
    el("summary", {},
      el("span", { className: "num", textContent: t.numero || "" }),
      el("span", { className: "intitule" }, el("strong", { textContent: t.titre }), ...(infos ? [el("small", { textContent: infos })] : []))));
  d.dataset.chemin = t.chemin;
  const remplir = () => {
    if (!d.open || d.querySelector(".texte")) return;
    const zone = el("div", { className: "texte" });
    if (suite(t.etat)) zone.append(el("p", { className: "suite", textContent: suite(t.etat) }));
    zone.append(...corps(t.corps));
    if (!t.corps) zone.append(el("p", { textContent: "Pas de description." }));
    if (!t.attente) {
      const { depot } = lireCle(CLES.compte, {});
      zone.append(el("p", {}, el("a", { textContent: "Ouvrir dans GitHub", target: "_blank", rel: "noopener", href: `https://github.com/${depot}/blob/HEAD/${encodeURI(t.chemin)}` })));
    }
    d.append(zone);
  };
  d.addEventListener("toggle", remplir);
  remplir();
  return d;
}

function section(groupe, ouverts) {
  const compte = groupe.tickets.length;
  const titre = [groupe.nom, " ", el("span", { className: "compte", textContent: compte || "" })];
  const lignes = groupe.tickets.map((t) => ligneTicket(t, ouverts));
  if (!groupe.replie) return el("section", {}, el("h2", {}, ...titre), ...lignes);
  const d = el("details", { className: "pli", open: ouverts.has(groupe.nom) }, el("summary", {}, ...titre), ...lignes);
  d.dataset.chemin = groupe.nom;
  return el("section", {}, d);
}

function afficher() {
  const attente = lireCle(CLES.attente, []);
  const contenu = JSON.stringify([attente, cache?.fichiers.map((f) => [f.chemin, f.texte])]);
  if (contenu !== affiche) {
    affiche = contenu;
    afficherTickets(attente);
    afficherProjets();
  }
  afficherEtat(attente.length);
}

function afficherTickets(attente) {
  const page = $("page");
  const ouverts = new Set([...page.querySelectorAll("details[open]")].map((d) => d.dataset.chemin));
  const vise = document.activeElement?.closest?.("#page details")?.dataset.chemin;
  const defilement = scrollY;
  const sections = [];
  if (attente.length) {
    const enAttente = attente.map((n) => ({ ...n, chemin: n.ref, numero: 0, corps: n.description ?? "", etat: "", attente: true }));
    sections.push(section({ nom: "Pas encore envoyés", tickets: enAttente }, ouverts));
  }
  if (cache) {
    const tickets = cache.fichiers.filter((f) => estTicket(f.chemin)).map((f) => lireTicket(f.chemin, f.texte));
    for (const g of classer(tickets)) {
      if (!g.tickets.length && !g.vide) continue;
      const s = section(g, ouverts);
      if (g.vide) s.classList.add("a-toi");
      if (!g.tickets.length) s.append(el("p", { className: "vide", textContent: g.vide }));
      sections.push(s);
    }
  }
  page.replaceChildren(...sections);
  if (vise) [...page.querySelectorAll("details")].find((d) => d.dataset.chemin === vise)?.querySelector("summary").focus({ preventScroll: true });
  scrollTo(0, defilement);
}

function afficherProjets() {
  const registre = cache?.fichiers.find((f) => f.chemin === "registry.yml");
  const noms = registre ? lireProjets(registre.texte) : [];
  const choix = $("projet");
  if (noms.join() === [...choix.options].slice(1).map((o) => o.value).join()) return;
  const voulu = choix.value || lireCle(CLES.brouillon, {}).projet || "";
  choix.replaceChildren(choix.options[0], ...noms.map((n) => new Option(n, n)));
  choix.value = noms.includes(voulu) ? voulu : "";
}

function afficherEtat(nbAttente) {
  const b = $("synchro");
  const reste = nbAttente ? `, ${nbAttente} en attente d’envoi` : "";
  $("souci-jeton").hidden = enCours || !["jeton", "acces"].includes(dernier?.cause);
  b.classList.toggle("souci", !enCours && dernier?.genre === "erreur");
  if (enCours) b.textContent = "Mise à jour…";
  else if (!dernier) b.textContent = "Mettre à jour";
  else if (dernier.genre === "ok") b.textContent = `À jour à ${dernier.heure}${reste}`;
  else b.textContent = `${dernier.texte.replace(/\.$/, "")}${reste}`;
}

// ---------- synchronisation ----------

async function synchroniser() {
  if (!hub || enCours) return;
  enCours = true;
  clearTimeout(rappel);
  afficherEtat(lireCle(CLES.attente, []).length);
  const avec = hub;
  try {
    // un onglet à la fois ; sans ce verrou, hub.js éviterait quand même le doublon
    await navigator.locks.request("carnet", async () => {
      if (avec !== hub) return; // déconnecté, ou jeton changé
      const notes = lireCle(CLES.attente, []);
      const etat = notes.length ? await avec.envoyer(notes, cache) : await avec.lire(cache);
      if (avec !== hub) return;
      garderCache(etat);
      const envoyees = new Set(notes.map((n) => n.ref));
      garder(CLES.attente, lireCle(CLES.attente, []).filter((n) => !envoyees.has(n.ref)));
    });
    if (avec === hub) dernier = { genre: "ok", heure: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) };
  } catch (e) {
    if (avec === hub) dernier = { genre: "erreur", cause: e.genre, texte: e.genre === "reseau" || !navigator.onLine ? "Hors ligne" : e.genre ? e.message : `Erreur : ${e.message}` };
  }
  enCours = false;
  if (avec !== hub) return synchroniser(); // sans effet si déconnecté
  afficher();
  if (dernier.genre === "erreur" && ["reseau", "serveur"].includes(dernier.cause)) rappel = setTimeout(synchroniser, 30000);
  const reste = lireCle(CLES.attente, []);
  if (dernier.genre === "ok" && reste.length) synchroniser(); // ajouté pendant l'envoi
}

// ---------- saisie ----------

const saisie = () => Object.fromEntries(CHAMPS.map((c) => [c, $(c).value]));

function montrerErreur(id, texte, champ) {
  for (const c of $(id).closest("form").elements) c.removeAttribute("aria-invalid");
  if (champ) $(champ).setAttribute("aria-invalid", "true");
  $(id).textContent = texte;
  $(id).hidden = !texte;
}

function ajouter(evenement) {
  evenement.preventDefault();
  const note = saisie();
  if (!note.titre.trim()) {
    montrerErreur("erreur-note", "Écris un titre.", "titre");
    $("titre").focus();
    return;
  }
  const trouvees = controler(composer(note, 0).texte); // tel qu'il sera écrit
  if (trouvees.length) {
    montrerErreur("erreur-note", `Ce texte contient ${trouvees.join(" et ")}. Retire-le : le carnet n’accepte aucune donnée réelle.`);
    return;
  }
  const maintenant = new Date();
  const jour = [maintenant.getFullYear(), maintenant.getMonth() + 1, maintenant.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  try {
    garder(CLES.attente, [...lireCle(CLES.attente, []), { ...note, ref: crypto.randomUUID().slice(0, 13), cree: jour }]);
  } catch {
    montrerErreur("erreur-note", "Cet appareil refuse d’enregistrer. Le texte est toujours là : copie-le avant de fermer.");
    return;
  }
  // le brouillon gardé peut être celui d'un autre onglet
  if (JSON.stringify(lireCle(CLES.brouillon, null)) === JSON.stringify(note)) localStorage.removeItem(CLES.brouillon);
  $("form-note").reset();
  $("details").open = false;
  montrerErreur("erreur-note", "");
  afficher();
  synchroniser();
}

function garderBrouillon() {
  montrerErreur("erreur-note", "");
  try {
    garder(CLES.brouillon, saisie());
  } catch { /* le texte reste à l'écran ; Ajouter signalera le problème */ }
}

function reprendreBrouillon() {
  const b = lireCle(CLES.brouillon, null);
  if (!b || CHAMPS.some((c) => $(c).value)) return; // ce qui est à l'écran est plus récent
  for (const c of CHAMPS) $(c).value = b[c] ?? "";
  $("details").open = CHAMPS.slice(1).some((c) => b[c]);
}

// ---------- connexion ----------

async function connecter(evenement) {
  evenement.preventDefault();
  const depot = $("depot").value.trim().replace(/^https:\/\/github\.com\//, "").replace(/(\.git)?\/?$/, "");
  const jeton = $("jeton").value.trim();
  montrerErreur("erreur-connexion", "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(depot)) return montrerErreur("erreur-connexion", "Écris le dépôt sous la forme compte/depot.");
  if (!jeton.startsWith("github_pat_"))
    return montrerErreur("erreur-connexion", "Ce n’est pas un jeton « fine-grained ». Les autres jetons ouvrent tous tes dépôts : crée-en un limité à celui-ci.");
  $("se-connecter").disabled = true;
  const celleCi = ++tentative;
  try {
    const essai = new Hub({ depot, jeton });
    const etat = await essai.lire(null);
    if (celleCi !== tentative) return; // annulée, ou déconnexion dans un autre onglet
    garder(CLES.compte, { depot, jeton });
    garderCache(etat);
    $("jeton").value = "";
    dernier = null;
    navigator.storage?.persist?.();
    ouvrir();
  } catch (e) {
    if (celleCi === tentative) montrerErreur("erreur-connexion", e.message);
  } finally {
    $("se-connecter").disabled = false;
  }
}

function deconnecter() {
  const n = lireCle(CLES.attente, []).length;
  const perdu = (n ? ` ${n} ticket(s) pas encore envoyé(s) seront perdus.` : "")
    + (CHAMPS.some((c) => $(c).value.trim()) ? " Le texte en cours de saisie aussi." : "");
  if (!confirm(`Retirer le jeton et les tickets de cet appareil ?${perdu}`)) return;
  Object.values(CLES).forEach((c) => localStorage.removeItem(c));
  ouvrir();
}

/** Un jeton expire : le remplacer garde les tickets en attente et le brouillon. */
function changerJeton() {
  $("depot").value = hub.depot;
  $("depot").readOnly = true;
  montrerConnexion();
  $("annuler").hidden = false;
  $("jeton").focus();
}

async function verifierLiaison() {
  const zone = $("liaison");
  try {
    const r = await fetch("https://api.github.com/zen", { cache: "no-store", signal: AbortSignal.timeout(10000) });
    zone.textContent = r.ok || r.status === 403 ? "possible" : `refusée (${r.status})`;
  } catch {
    zone.textContent = "impossible";
  }
}

function montrerConnexion() {
  $("connexion").hidden = false;
  $("carnet").hidden = true;
  $("installer").hidden = !/iPhone|iPad/.test(navigator.userAgent) || navigator.standalone === true;
  verifierLiaison();
}

function ouvrir() {
  tentative++;
  $("demarrage").hidden = true;
  $("annuler").hidden = true;
  $("depot").readOnly = false;
  montrerErreur("erreur-connexion", "");
  const compte = lireCle(CLES.compte, null);
  if (!compte) {
    hub = dernier = cache = null;
    clearTimeout(rappel);
    $("form-note").reset();
    $("page").replaceChildren();
    affiche = "";
    montrerConnexion();
    return;
  }
  $("connexion").hidden = true;
  $("carnet").hidden = false;
  hub = new Hub(compte);
  cache ??= lireCle(CLES.cache, null);
  afficher();
  reprendreBrouillon();
  synchroniser();
}

$("form-connexion").addEventListener("submit", connecter);
$("form-note").addEventListener("submit", ajouter);
$("form-note").addEventListener("input", garderBrouillon);
$("synchro").addEventListener("click", synchroniser);
$("deconnecter").addEventListener("click", deconnecter);
$("annuler").addEventListener("click", () => { $("jeton").value = ""; ouvrir(); });
document.querySelectorAll(".changer-jeton").forEach((b) => b.addEventListener("click", changerJeton));
addEventListener("storage", (e) => { // un autre onglet a changé le compte, ou ajouté un ticket
  if (e.key === CLES.compte || e.key === null) ouvrir();
  else if (e.key === CLES.attente && hub) afficher();
});
addEventListener("online", synchroniser);
addEventListener("offline", () => {
  dernier = { genre: "erreur", texte: "Hors ligne" };
  if (hub) afficher();
});
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && synchroniser());
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {}); // sans lui, seul le hors-ligne manque

if (AbortSignal.timeout && navigator.locks) ouvrir(); // sinon la page garde le message « trop ancien »
