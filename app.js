import { controler } from "./regles.js";
import { Hub } from "./hub.js";
import { classer, composer, correspond, estTicket, etatConnu, ETATS, lireProjet, lireProjets, lireTicket, modifier, PRIORITES, reunir, suite, TYPES } from "./ticket.js";

const $ = (id) => document.getElementById(id);
const CLES = { compte: "carnet.compte", cache: "carnet.cache", attente: "carnet.attente", brouillon: "carnet.brouillon",
  modifs: "carnet.modifs", edition: "carnet.edition" };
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
const RISQUES = { low: "faible", medium: "moyen", high: "élevé" };
const nbAttente = () => lireCle(CLES.attente, []).length + lireCle(CLES.modifs, []).filter((m) => !m.conflit).length;
const bouton = (texte, action, classe = "") => el("button", { type: "button", textContent: texte, className: classe, onclick: action });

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
    if (t.modifie) zone.append(el("p", { className: "en-attente", textContent: "Ta modification n’est pas encore envoyée." }));
    if (suite(t.etat)) zone.append(el("p", { className: "suite", textContent: suite(t.etat) }));
    zone.append(...corps([t.avant, t.corps].filter(Boolean).join("\n\n")));
    if (!t.corps && !t.avant) zone.append(el("p", { textContent: "Pas de description." }));
    if (!t.attente) {
      const { depot } = lireCle(CLES.compte, {});
      if (t.conflit) zone.append(el("p", { className: "en-attente", textContent: "Choisis d’abord entre les deux versions, en haut de la page." }));
      else zone.append(el("div", { className: "actions" }, bouton("Modifier", () => editer(t.chemin)),
        ...(t.etat === "Inbox" ? [bouton("Marquer prêt", () => marquerPret(t), "discret")] : [])));
      zone.append(el("p", {}, el("a", { textContent: "Ouvrir dans GitHub", target: "_blank", rel: "noopener", href: `https://github.com/${depot}/blob/HEAD/${encodeURI(t.chemin)}` })));
    }
    d.append(zone);
  };
  d.addEventListener("toggle", remplir);
  remplir();
  return d;
}

/** Les deux côtés ont changé la même chose : montrer les deux textes et laisser choisir. */
function ligneConflit(m) {
  const { sien, base } = m.conflit;
  // ma version, avec ce que l'autre a changé ailleurs : choisir la mienne ne défait que ce qui se contredit
  const mienne = sien === null ? m.texte : reunir(base, m.texte, sien, true);
  const remplacer = async (f) => {
    try {
      await changer(CLES.modifs, (l) => l.flatMap((x) => (x.chemin === m.chemin && x.texte === m.texte && x.conflit?.sien === sien ? f() : [x])));
    } catch {
      dernier = { genre: "erreur", texte: "Cet appareil refuse d’enregistrer" };
    }
    afficher();
    synchroniser();
  };
  const zone = el("div", { className: "texte" },
    el("p", { className: "suite", textContent: sien === null ? "Ce ticket n’existe plus dans le dépôt. Copie ton texte si tu en as besoin." : "Ce ticket a changé des deux côtés. Rien n’a été écrasé." }),
    el("h3", { textContent: "Ta version" }), el("pre", { textContent: mienne }));
  if (sien !== null) zone.append(el("h3", { textContent: "Version du dépôt" }), el("pre", { textContent: sien }));
  zone.append(el("div", { className: "actions" },
    ...(sien === null ? [] : [bouton("Garder la mienne", () => remplacer(() => [{ chemin: m.chemin, base: sien, texte: mienne }])), bouton("Reprendre à la main", () => editer(m.chemin, { depart: mienne, resout: { sien, mien: m.texte } }), "discret")]),
    bouton(sien === null ? "Retirer d’ici" : "Garder celle du dépôt", () => remplacer(() => []), "discret")));
  const t = lireTicket(m.chemin, m.texte);
  return el("div", { className: "ticket conflit" }, el("p", { className: "intitule" }, el("strong", { textContent: `T-${String(t.numero).padStart(4, "0")} : ${t.titre}` })), zone);
}

function fiche(nom) {
  const p = lireProjet(cache.fichiers.find((f) => f.chemin === "registry.yml")?.texte ?? "", nom);
  const infos = [p.current_version && p.current_version !== "null" ? `Version ${p.current_version} en production` : "Version en production inconnue",
    RISQUES[p.risk] ? `risque ${RISQUES[p.risk]}` : ""].filter(Boolean).join(", ");
  return el("div", { className: "fiche" }, el("h2", { textContent: nom }), el("p", { textContent: `${infos}.` }),
    ...(p.points.length ? [el("p", { textContent: "Points ouverts :" }), el("ul", {}, ...p.points.map((x) => el("li", { textContent: x })))] : []));
}

function section(groupe, ouverts) {
  const compte = groupe.tickets.length;
  const titre = [groupe.nom, " ", el("span", { className: "compte", textContent: compte || "" })];
  const lignes = groupe.tickets.map((t) => ligneTicket(t, ouverts));
  if (!groupe.replie) return el("section", {}, el("h2", {}, ...titre), ...lignes);
  const d = el("details", { className: "pli", open: ouverts.has(groupe.nom) || !!$("chercher").value.trim() }, el("summary", {}, ...titre), ...lignes);
  d.dataset.chemin = groupe.nom;
  return el("section", {}, d);
}

function afficher() {
  const attente = lireCle(CLES.attente, []);
  const modifs = lireCle(CLES.modifs, []);
  const contenu = JSON.stringify([attente, modifs, $("chercher").value, $("filtre").value, cache?.fichiers.map((f) => [f.chemin, f.texte])]);
  if (contenu !== affiche) {
    affiche = contenu;
    afficherProjets();
    afficherTickets(attente, modifs);
  }
  afficherEtat();
}

function afficherTickets(attente, modifs) {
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
    const conflits = modifs.filter((m) => m.conflit);
    if (conflits.length) {
      const s = el("section", {}, el("h2", { textContent: "Deux versions" }), ...conflits.map(ligneConflit));
      s.classList.add("a-toi");
      sections.push(s);
    }
    const cherche = $("chercher").value, projet = $("filtre").value;
    if (projet) sections.push(fiche(projet));
    const tickets = cache.fichiers.filter((f) => estTicket(f.chemin)).map((f) => {
      const m = modifs.find((x) => x.chemin === f.chemin && !x.conflit);
      return { ...lireTicket(f.chemin, m?.texte ?? f.texte), texte: m?.texte ?? f.texte, modifie: !!m, conflit: modifs.some((x) => x.chemin === f.chemin && x.conflit) };
    }).filter((t) => (!projet || t.projet === projet) && correspond(t, cherche));
    if (!tickets.length && (projet || cherche.trim())) sections.push(el("p", { className: "vide", textContent: "Aucun ticket ne correspond." }));
    else for (const g of classer(tickets)) {
      if (!g.tickets.length && (!g.vide || projet || cherche.trim())) continue;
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

const remplirChoix = (choix, noms) => {
  const voulu = choix.value;
  choix.replaceChildren(choix.options[0], ...noms.map((n) => new Option(n, n)));
  choix.value = noms.includes(voulu) ? voulu : "";
};

function afficherProjets() {
  const registre = cache?.fichiers.find((f) => f.chemin === "registry.yml");
  const noms = registre ? lireProjets(registre.texte) : [];
  const choix = $("projet");
  if (noms.join() === [...choix.options].slice(1).map((o) => o.value).join()) return;
  remplirChoix(choix, noms);
  if (!choix.value) choix.value = noms.includes(lireCle(CLES.brouillon, {}).projet) ? lireCle(CLES.brouillon, {}).projet : "";
  remplirChoix($("filtre"), noms);
}

function afficherEtat() {
  const b = $("synchro");
  const n = nbAttente();
  const reste = n ? `, ${n} en attente d’envoi` : "";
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
  afficherEtat();
  const avec = hub;
  try {
    // un onglet à la fois ; sans ce verrou, hub.js éviterait quand même le doublon
    await navigator.locks.request("carnet", async () => {
      if (avec !== hub) return; // déconnecté, ou jeton changé
      const notes = lireCle(CLES.attente, []);
      const modifs = lireCle(CLES.modifs, []).filter((m) => !m.conflit);
      const { etat, conflits } = await avec.envoyer(notes, cache, modifs, (commit, chemins) => changer(CLES.modifs, (l) => l.map((m) => {
        const envoyee = modifs.find((x) => x.chemin === m.chemin);
        if (!envoyee || !chemins.includes(m.chemin)) return m;
        const tente = { commit, envoye: envoyee.texte };
        envoyee.tentes = [...(envoyee.tentes ?? []), tente]; // pour l'essai suivant de ce même envoi
        return { ...m, tentes: [...(m.tentes ?? []), tente] };
      })));
      if (avec !== hub) return;
      garderCache(etat);
      const envoyees = new Set(notes.map((n) => n.ref));
      await changer(CLES.attente, (l) => l.filter((n) => !envoyees.has(n.ref)));
      await changer(CLES.modifs, (l) => l.flatMap((m) => {
        const envoyee = modifs.find((x) => x.chemin === m.chemin);
        if (!envoyee || m.conflit) return [m];
        if (conflits.has(m.chemin)) return [{ ...m, conflit: conflits.get(m.chemin) }];
        // retouché pendant l'envoi : la suite part de ce qui vient d'être écrit
        return m.texte === envoyee.texte ? [] : [{ chemin: m.chemin, base: envoyee.texte, texte: m.texte }];
      }));
    });
    if (avec === hub) dernier = { genre: "ok", heure: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) };
  } catch (e) {
    if (avec === hub) dernier = { genre: "erreur", cause: e.genre, texte: e.genre === "reseau" || !navigator.onLine ? "Hors ligne" : e.genre ? e.message : `Erreur : ${e.message}` };
  }
  enCours = false;
  if (avec !== hub) return synchroniser(); // sans effet si déconnecté
  afficher();
  if (dernier.genre === "erreur" && ["reseau", "serveur"].includes(dernier.cause)) rappel = setTimeout(synchroniser, 30000);
  if (dernier.genre === "ok" && nbAttente()) synchroniser(); // ajouté pendant l'envoi
}

// ---------- saisie ----------

const saisie = () => Object.fromEntries(CHAMPS.map((c) => [c, $(c).value]));

function montrerErreur(id, texte, champ) {
  for (const c of $(id).closest("form").elements) c.removeAttribute("aria-invalid");
  if (champ) $(champ).setAttribute("aria-invalid", "true");
  $(id).textContent = texte;
  $(id).hidden = !texte;
}

async function ajouter(evenement) {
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
  $("form-note").reset(); // tout de suite : le titre suivant peut déjà arriver
  $("details").open = false;
  try {
    await changer(CLES.attente, (l) => [...l, { ...note, ref: crypto.randomUUID().slice(0, 13), cree: jour }]);
  } catch {
    const libre = CHAMPS.every((c) => !$(c).value);
    if (libre) for (const c of CHAMPS) $(c).value = note[c];
    montrerErreur("erreur-note", libre ? "Cet appareil refuse d’enregistrer. Le texte est toujours là : copie-le avant de fermer."
      : `Cet appareil refuse d’enregistrer. Copie ce ticket avant de fermer : ${note.titre}${note.description ? `\n${note.description}` : ""}`);
    return;
  }
  // le brouillon gardé peut être celui d'un autre onglet
  if (JSON.stringify(lireCle(CLES.brouillon, null)) === JSON.stringify(note)) localStorage.removeItem(CLES.brouillon);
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

// ---------- modification ----------

/** Change une liste gardée sur l'appareil. Sous verrou : deux onglets ne peuvent pas se remplacer. */
const changer = (cle, f) => navigator.locks.request("carnet.file", () => {
  const avant = lireCle(cle, []);
  const apres = f(avant);
  if (JSON.stringify(avant) !== JSON.stringify(apres)) garder(cle, apres);
});

/**
 * Met une modification dans la file. `depart` est le texte que la personne avait sous les yeux.
 * Rend false si un autre onglet a changé la même chose entre-temps : rien n'est alors remplacé.
 */
async function enregistrerModif(chemin, depart, texte, resout) {
  let accepte = true;
  await changer(CLES.modifs, (l) => {
    const deja = l.find((m) => m.chemin === chemin);
    let m;
    if (!deja) m = { chemin, base: resout?.sien ?? depart, texte };
    else if (deja.conflit && resout && deja.texte === resout.mien && deja.conflit.sien === resout.sien) m = { chemin, base: resout.sien, texte };
    else {
      const reuni = reunir(depart, texte, deja.texte);
      accepte = reuni !== null;
      m = accepte ? { ...deja, texte: reuni } : deja; // base, conflit et envois tentés restent
    }
    // même revenue au texte d'origine, une modification peut-être déjà envoyée reste : il faut la défaire
    return [...l.filter((x) => x.chemin !== chemin), ...(!deja && m.base === m.texte ? [] : [m])];
  });
  if (accepte) {
    afficher();
    synchroniser();
  }
  return accepte;
}

async function marquerPret(t) {
  try {
    if (await enregistrerModif(t.chemin, t.texte, modifier(t.texte, { champs: { statut: "Ready" } }))) return;
    dernier = { genre: "erreur", texte: "Ce ticket vient de changer dans un autre onglet" };
  } catch {
    dernier = { genre: "erreur", texte: "Cet appareil refuse d’enregistrer" };
  }
  afficher();
}

// { chemin, depart, resout } : depart est le texte ouvert, resout { sien, mien } les deux textes quand on tranche un conflit
let edition = null;
// Un texte en cours par onglet. Le verrou dit quels onglets vivent encore ; celui d'un onglet fermé est repris.
const ONGLET = crypto.randomUUID();
const verrou = (onglet) => `carnet.onglet.${onglet}`;
navigator.locks?.request(verrou(ONGLET), () => new Promise(() => {}));
const editions = () => lireCle(CLES.edition, {});
const E_CHAMPS = ["statut", "projet", "type", "priorite"];

function montrerEdition(oui) {
  $("form-edition").hidden = !oui;
  for (const id of ["form-note", "outils", "page"]) $(id).hidden = oui;
  document.querySelector("footer").hidden = oui;
}

/** `reprise` : trancher un conflit, ou retrouver un texte (`saisi`) interrompu par la fermeture de l'application. */
function editer(chemin, reprise) {
  const { saisi, ...debut } = reprise ?? {};
  const m = lireCle(CLES.modifs, []).find((x) => x.chemin === chemin && !x.conflit);
  edition = { depart: m?.texte ?? cache?.fichiers.find((f) => f.chemin === chemin)?.texte, ...debut, chemin, defilement: scrollY };
  const t = lireTicket(chemin, saisi ?? edition.depart);
  const listes = { statut: ETATS, projet: [...$("projet").options].slice(1).map((o) => o.value), type: TYPES, priorite: PRIORITES };
  const valeurs = { statut: t.etat, projet: t.projet, type: t.type, priorite: t.priorite };
  for (const c of E_CHAMPS) {
    const noms = listes[c].includes(valeurs[c]) || !valeurs[c] ? listes[c] : [valeurs[c], ...listes[c]];
    $(`e-${c}`).replaceChildren(new Option("Non précisé", ""), ...noms.map((n) => new Option(c === "projet" ? n : n[0].toUpperCase() + n.slice(1), n)));
    $(`e-${c}`).value = valeurs[c];
  }
  $("edition-nom").textContent = `Modifier T-${String(t.numero).padStart(4, "0")}`;
  $("e-titre").value = t.titre;
  $("e-corps").value = t.corps;
  montrerErreur("erreur-edition", "");
  montrerEdition(true);
  $("edition-nom").focus();
  scrollTo(0, 0);
}

const texteEdite = () => modifier(edition.depart, {
  champs: Object.fromEntries(E_CHAMPS.map((c) => [c, $(`e-${c}`).value])), titre: $("e-titre").value, corps: $("e-corps").value,
});

function garderEdition() {
  montrerErreur("erreur-edition", "");
  try {
    garder(CLES.edition, { ...editions(), [ONGLET]: { chemin: edition.chemin, depart: edition.depart, resout: edition.resout, saisi: texteEdite() } });
  } catch { /* le texte reste à l'écran ; Enregistrer signalera le problème */ }
}

function fermerEdition() {
  const { defilement } = edition;
  edition = null;
  const { [ONGLET]: _, ...autres } = editions();
  try {
    garder(CLES.edition, autres);
  } catch {
    localStorage.removeItem(CLES.edition);
  }
  montrerEdition(false);
  scrollTo(0, defilement);
  reprendreEdition();
}

async function enregistrerEdition(evenement) {
  evenement.preventDefault();
  if ($("edition-champs").disabled) return;
  if (!$("e-titre").value.trim()) {
    montrerErreur("erreur-edition", "Écris un titre.", "e-titre");
    return $("e-titre").focus();
  }
  const texte = texteEdite();
  const deja = new Set(`${edition.depart}\n${edition.resout?.sien ?? ""}`.split(/\r?\n/)); // un texte ancien ne bloque pas une correction
  const trouvees = controler(texte.split("\n").filter((l) => !deja.has(l)).join("\n"));
  if (trouvees.length) return montrerErreur("erreur-edition", `Ce texte contient ${trouvees.join(" et ")}. Retire-le : le carnet n’accepte aucune donnée réelle.`);
  const { chemin, depart, resout } = edition;
  $("edition-champs").disabled = true; // ni frappe ni « Annuler » avant la réponse
  try {
    if ((resout || texte !== modifier(depart, {})) && !await enregistrerModif(chemin, depart, texte, resout))
      return montrerErreur("erreur-edition", "Ce ticket a changé au même endroit dans un autre onglet. Copie ton texte, annule, puis rouvre le ticket.");
  } catch {
    return montrerErreur("erreur-edition", "Cet appareil refuse d’enregistrer. Le texte est toujours là : copie-le avant de fermer.");
  } finally {
    $("edition-champs").disabled = false;
  }
  if (edition) fermerEdition();
}

function abandonnerEdition() {
  if (texteEdite() !== modifier(edition.depart, {}) && !confirm("Abandonner ta modification ?")) return;
  fermerEdition();
}

/** Rouvre un texte laissé en cours par une application ou un onglet fermé. */
async function reprendreEdition() {
  if (edition || !Object.keys(editions()).length) return;
  const vivants = new Set((await navigator.locks.query()).held.map((v) => v.name));
  const [onglet, e] = Object.entries(editions()).find(([o]) => o !== ONGLET && !vivants.has(verrou(o))) ?? [];
  if (!e || edition || !hub) return;
  try {
    const { [onglet]: _, ...autres } = editions();
    garder(CLES.edition, { ...autres, [ONGLET]: e });
  } catch { /* appareil plein : le texte reste gardé sous l'ancien nom */ }
  editer(e.chemin, e);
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
    + (lireCle(CLES.modifs, []).length ? " Des modifications pas encore envoyées seront perdues." : "")
    + (Object.keys(editions()).length ? " Une modification en cours aussi." : "")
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
    $("outils").reset();
    affiche = "";
    edition = null;
    montrerEdition(false);
    montrerConnexion();
    return;
  }
  $("connexion").hidden = true;
  $("carnet").hidden = false;
  hub = new Hub(compte);
  cache ??= lireCle(CLES.cache, null);
  if (!Array.isArray(cache?.fichiers)) cache = null;
  afficher();
  reprendreBrouillon();
  reprendreEdition();
  synchroniser();
}

$("form-connexion").addEventListener("submit", connecter);
$("form-note").addEventListener("submit", ajouter);
$("form-note").addEventListener("input", garderBrouillon);
$("form-edition").addEventListener("submit", enregistrerEdition);
$("form-edition").addEventListener("input", garderEdition);
$("abandonner").addEventListener("click", abandonnerEdition);
$("outils").addEventListener("submit", (e) => { e.preventDefault(); $("chercher").blur(); });
$("outils").addEventListener("input", () => afficher());
$("synchro").addEventListener("click", synchroniser);
$("deconnecter").addEventListener("click", deconnecter);
$("annuler").addEventListener("click", () => { $("jeton").value = ""; ouvrir(); });
document.querySelectorAll(".changer-jeton").forEach((b) => b.addEventListener("click", changerJeton));
addEventListener("storage", (e) => { // un autre onglet a changé le compte, ou ajouté un ticket
  if (e.key === CLES.compte || e.key === null) ouvrir();
  else if ([CLES.attente, CLES.modifs].includes(e.key) && hub) afficher();
});
addEventListener("online", synchroniser);
addEventListener("offline", () => {
  dernier = { genre: "erreur", texte: "Hors ligne" };
  if (hub) afficher();
});
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && synchroniser());
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {}); // sans lui, seul le hors-ligne manque

if (AbortSignal.timeout && navigator.locks) ouvrir(); // sinon la page garde le message « trop ancien »
