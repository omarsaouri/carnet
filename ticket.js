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

export function lireTicket(chemin, texte) {
  const lignes = texte.replace(/^\uFEFF/, "").split(/\r?\n/);
  const champs = {};
  let debut = 0;
  if (lignes[0] === "---") {
    const fin = lignes.indexOf("---", 1);
    if (fin > 0) {
      for (const ligne of lignes.slice(1, fin)) {
        const m = /^([\w-]+):\s*(.*)$/.exec(ligne);
        if (m) champs[m[1]] = m[2].trim();
      }
      debut = fin + 1;
    }
  }
  const reste = lignes.slice(debut);
  const t = reste.findIndex((l) => l.startsWith("# "));
  return {
    chemin,
    numero: numero(chemin),
    titre: t < 0 ? chemin.split("/").pop() : reste[t].slice(2).trim(),
    etat: champs.statut ?? "",
    projet: champs.projet ?? "",
    type: champs.type ?? "",
    priorite: champs.priorite ?? "",
    ref: champs.carnet ?? "",
    corps: (t < 0 ? reste : reste.filter((_, i) => i !== t)).join("\n").trim(),
  };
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

const uneLigne = (s) => (s ?? "").replace(/\s+/g, " ").trim();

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
