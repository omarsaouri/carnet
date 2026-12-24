// Format des tickets : lecture, écriture, classement. Aucun accès réseau ni page ici.

export const TYPES = ["bug", "feature", "improvement"];
export const PRIORITES = ["haute", "moyenne", "basse"];

// Le tableau répond à une question : à qui est-ce le tour ?
export const GROUPES = [
  { nom: "À toi", etats: ["Clarifying", "Review", "Blocked"], vide: "Rien ne t’attend." },
  { nom: "Chez Claude", etats: ["In progress", "Testing", "Rolled back"] },
  { nom: "Sur le PC", etats: ["Waiting for PC", "Deploying"] },
  { nom: "Prêts à lancer", etats: ["Ready"] },
  { nom: "Boîte de réception", etats: ["Inbox"] },
  { nom: "État inconnu", etats: [] },
  { nom: "Terminés", etats: ["Done"], replie: true },
];

const SUITES = {
  Clarifying: "Claude attend une réponse de ta part.",
  Review: "La pull request est prête : fusionne-la, puis commente deploy et ton code.",
  Blocked: "Le ticket est bloqué. Lis le suivi pour savoir pourquoi.",
  "Waiting for PC": "Le PC doit lancer les tests.",
  Deploying: "Le PC déploie après ton commentaire deploy.",
  "Rolled back": "La version précédente a été remise. Claude analyse la cause.",
  Ready: "Dis à Claude : work on ready tickets.",
};
export const suite = (etat) => SUITES[etat] ?? "";

const FICHIER = /^tickets\/T-(\d{4,})(?:-[^/]*)?\.md$/;
export const estTicket = (chemin) => FICHIER.test(chemin);
const numero = (chemin) => Number(FICHIER.exec(chemin)?.[1] ?? 0);

const uneLigne = (s) => (s ?? "").replace(/\s+/g, " ").trim();

// sans les lignes vides du début et de la fin ; le retrait de la première ligne compte
const net = (lignes) => lignes.join("\n").replace(/^(?:[ \t]*\n)+/, "").trimEnd();

function decouper(texte) {
  const lignes = texte.replace(/^\uFEFF/, "").split(/\r?\n/);
  const champs = {};
  let debut = 0;
  if (lignes[0] === "---") {
    const fin = lignes.indexOf("---", 1);
    if (fin > 0) {
      for (const ligne of lignes.slice(1, fin)) {
        const m = /^([\w-]+):\s*(.*)$/.exec(ligne);
        if (m && !(m[1] in champs)) champs[m[1]] = m[2].trim();
        else if (ligne.trim()) { // liste, commentaire, doublon : gardé tel quel, à sa place
          let cle = `\0${ligne}`;
          while (cle in champs) cle += "\0";
          champs[cle] = ligne;
        }
      }
      debut = fin + 1;
    }
  }
  const reste = lignes.slice(debut);
  const t = reste.findIndex((l) => l.startsWith("# "));
  return {
    champs,
    avant: t < 0 ? "" : net(reste.slice(0, t)), // un texte placé avant le titre y reste
    titre: t < 0 ? "" : reste[t].slice(2).trim(),
    corps: net(reste.slice(t + 1)),
  };
}

export function lireTicket(chemin, texte) {
  const { champs, avant, titre, corps } = decouper(texte);
  return {
    chemin,
    numero: numero(chemin),
    titre: titre || chemin.split("/").pop(),
    etat: champs.statut ?? "",
    projet: champs.projet ?? "",
    type: champs.type ?? "",
    priorite: champs.priorite ?? "",
    ref: champs.carnet ?? "",
    avant,
    corps,
  };
}

const assembler = ({ champs, avant, titre, corps }) => {
  const entete = Object.entries(champs).filter(([, v]) => v !== undefined).map(([c, v]) => (c[0] === "\0" ? v : `${c}: ${v}`.trimEnd()));
  const morceaux = [avant, titre && `# ${titre}`, corps].filter(Boolean);
  return `${entete.length ? `---\n${entete.join("\n")}\n---\n\n` : ""}${morceaux.join("\n\n")}\n`;
};

/** Le même fichier avec d'autres valeurs. Un champ vide disparaît, un champ inconnu du carnet reste. */
export function modifier(texte, { champs = {}, titre, corps }) {
  const t = decouper(texte);
  const propres = Object.fromEntries(Object.entries(champs).map(([c, v]) => [c, uneLigne(v) || undefined]));
  return assembler({
    champs: { ...t.champs, ...propres },
    avant: t.avant,
    titre: uneLigne(titre ?? t.titre),
    corps: net((corps ?? t.corps).split(/\r\n?|\n/)),
  });
}

/**
 * Réunit deux modifications d'un même fichier. null si elles touchent la même chose : c'est à la personne de choisir.
 * `garderMien` tranche ces endroits, et eux seuls, en faveur de `mien`.
 */
export function reunir(base, mien, sien, garderMien = false) {
  if (sien === base || sien === mien) return mien;
  if (mien === base) return sien;
  const [b, m, s] = [base, mien, sien].map(decouper);
  let conflit = false;
  const choisir = (x, y, z) => {
    if (y === x || y === z) return z;
    if (z !== x) conflit = true;
    return y;
  };
  const champs = {};
  for (const c of new Set([...Object.keys(s.champs), ...Object.keys(m.champs)])) champs[c] = choisir(b.champs[c], m.champs[c], s.champs[c]);
  const r = { champs, avant: choisir(b.avant, m.avant, s.avant), titre: choisir(b.titre, m.titre, s.titre), corps: choisir(b.corps, m.corps, s.corps) };
  return conflit && !garderMien ? null : assembler(r);
}

export const ETATS = ["Inbox", "Clarifying", "Ready", "In progress", "Testing", "Waiting for PC", "Review", "Deploying", "Done", "Blocked", "Rolled back"];

const simple = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Tous les mots cherchés sont dans le ticket, sans tenir compte des accents. */
export function correspond(t, cherche) {
  const texte = simple(`T-${String(t.numero).padStart(4, "0")} ${t.titre} ${t.projet} ${t.etat} ${t.corps}`);
  return simple(cherche).split(/\s+/).filter(Boolean).every((mot) => texte.includes(mot));
}

const CONNUS = new Set(GROUPES.flatMap((g) => g.etats));
export const etatConnu = (etat) => CONNUS.has(etat);

export function classer(tickets) {
  const rang = (t) => {
    const i = PRIORITES.indexOf(t.priorite);
    return i < 0 ? 1 : i; // sans priorité = moyenne
  };
  return GROUPES.map((g) => ({
    ...g,
    tickets: tickets
      .filter((t) => (g.etats.length ? g.etats.includes(t.etat) : !etatConnu(t.etat)))
      .sort((a, b) => (g.replie ? 0 : rang(a) - rang(b)) || b.numero - a.numero),
  }));
}

/** Ce que le registre dit d'un projet. Lecture simple : les champs utiles au carnet, pas tout le YAML. */
export function lireProjet(registre, nom) {
  const lignes = registre.split(/\r?\n/);
  const debut = lignes.findIndex((l) => new RegExp(`^ {2}${nom.replace(/[.]/g, "\\.")}:\\s*(#.*)?$`).test(l));
  const projet = { points: [] };
  if (debut < 0) return projet;
  const valeur = (v) => (/^"((?:[^"\\]|\\.)*)"/.exec(v)?.[1].replace(/\\(.)/g, "$1") ?? v.replace(/\s+#.*$/, "").trim());
  for (const l of lignes.slice(debut + 1)) {
    if (/^ {0,2}\S/.test(l)) break;
    const champ = /^ {4}([\w]+):\s*(.*)$/.exec(l);
    const point = /^ {6}- (.*)$/.exec(l);
    if (champ) projet[champ[1]] = valeur(champ[2]);
    else if (point) projet.points.push(valeur(point[1]));
  }
  return projet;
}

export function lireProjets(registre) {
  const noms = [];
  let dedans = false;
  for (const ligne of registre.split(/\r?\n/)) {
    if (/^\S/.test(ligne) && !ligne.startsWith("#")) dedans = /^(projects|tools):/.test(ligne);
    const m = dedans && /^ {2}([\w.-]+):\s*(#.*)?$/.exec(ligne);
    if (m) noms.push(m[1]);
  }
  return noms;
}


function sujet(titre) {
  const s = uneLigne(titre).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/œ/g, "oe").replace(/æ/g, "ae").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s.slice(0, 50).replace(/-+$/, "");
}

export function prochainNumero(chemins) {
  return Math.max(0, ...chemins.map(numero)) + 1;
}

export function composer(note, n) {
  const id = `T-${String(n).padStart(4, "0")}`;
  const s = sujet(note.titre);
  const champs = [
    ["id", id], ["projet", note.projet], ["type", note.type], ["priorite", note.priorite],
    ["statut", "Inbox"], ["cree", note.cree], ["source", "carnet"], ["carnet", note.ref],
  ].filter(([, v]) => uneLigne(v)).map(([c, v]) => `${c}: ${uneLigne(v)}`);
  const description = (note.description ?? "").replace(/\r\n?/g, "\n").trim();
  return {
    id,
    chemin: `tickets/${id}${s ? `-${s}` : ""}.md`,
    texte: `---\n${champs.join("\n")}\n---\n\n# ${uneLigne(note.titre)}\n${description ? `\n${description}\n` : ""}`,
  };
}
