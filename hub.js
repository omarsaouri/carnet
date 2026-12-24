// Lecture et écriture du dépôt privé par l'API GitHub.
// Une écriture n'avance la branche que si elle n'a pas bougé depuis la lecture : rien n'est jamais écrasé.

import { composer, estTicket, lireTicket, prochainNumero, reunir } from "./ticket.js";

export class ErreurHub extends Error {
  constructor(genre, message, statut) {
    super(message);
    this.statut = statut;
    this.genre = genre; // reseau, jeton, acces, limite, conflit, serveur
  }
}

const decoder = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

export class Hub {
  constructor({ depot, jeton, fetch: appeler = (...a) => fetch(...a) }) {
    Object.assign(this, { depot, jeton, appeler });
  }

  async api(methode, chemin, corps) {
    let r;
    try {
      r = await this.appeler(`https://api.github.com/repos/${this.depot}${chemin}`, {
        method: methode,
        cache: "no-store",
        signal: AbortSignal.timeout(20000),
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.jeton}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(corps ? { "Content-Type": "application/json" } : {}),
        },
        body: corps ? JSON.stringify(corps) : undefined,
      });
      if (r.ok) return await r.json();
    } catch {
      throw new ErreurHub("reseau", "GitHub ne répond pas.");
    }
    if (r.status === 401) throw new ErreurHub("jeton", "GitHub refuse le jeton : il est faux ou expiré.");
    if (r.status === 429 || (r.status === 403 && (r.headers.get("retry-after") || r.headers.get("x-ratelimit-remaining") === "0")))
      throw new ErreurHub("limite", "Trop de demandes à GitHub. Réessaie dans quelques minutes.");
    if (r.status === 403 || r.status === 404)
      throw new ErreurHub("acces", methode === "GET"
        ? "Dépôt introuvable avec ce jeton. Vérifie le nom et les accès du jeton."
        : "Le jeton ne peut pas écrire. Il lui faut « Contents : Read and write ».", r.status);
    if (methode === "PATCH" && (r.status === 409 || r.status === 422)) throw new ErreurHub("conflit", "Le dépôt a changé entre-temps.");
    throw new ErreurHub("serveur", `GitHub a répondu par une erreur (${r.status}).`);
  }

  /** État du dépôt. `connu` (lecture précédente) évite de relire ce qui n'a pas changé. */
  async lire(connu) {
    this.branche ??= (await this.api("GET", "")).default_branch;
    const tete = (await this.api("GET", `/git/ref/heads/${this.branche}`)).object.sha;
    if (connu?.tete === tete) return connu;
    const arbre = (await this.api("GET", `/git/commits/${tete}`)).tree.sha;
    const liste = await this.api("GET", `/git/trees/${arbre}?recursive=1`);
    if (liste.truncated) throw new ErreurHub("serveur", "Le dépôt est trop gros pour être lu en une fois.");
    const voulus = liste.tree.filter((f) => f.type === "blob" && (estTicket(f.path) || f.path === "registry.yml"));
    const deja = new Map((connu?.fichiers ?? []).map((f) => [f.sha, f.texte]));
    const fichiers = [];
    for (let i = 0; i < voulus.length; i += 6) {
      fichiers.push(...await Promise.all(voulus.slice(i, i + 6).map(async ({ path, sha }) => ({
        chemin: path,
        sha,
        texte: deja.get(sha) ?? decoder((await this.api("GET", `/git/blobs/${sha}`)).content),
      }))));
    }
    return { tete, arbre, fichiers };
  }

  async ecrire(etat, fichiers, message, avant = () => {}) {
    const arbre = await this.api("POST", "/git/trees", {
      base_tree: etat.arbre,
      tree: fichiers.map((f) => ({ path: f.chemin, mode: "100644", type: "blob", content: f.texte })),
    });
    const commit = await this.api("POST", "/git/commits", { message, tree: arbre.sha, parents: [etat.tete] });
    await avant(commit.sha);
    await this.api("PATCH", `/git/refs/heads/${this.branche}`, { sha: commit.sha, force: false });
  }

  /** Ce commit est-il dans l'historique de la branche ? Seule façon sûre de savoir si un envoi sans réponse est arrivé. */
  async contient(commit, tete) {
    try {
      return ["ahead", "identical"].includes((await this.api("GET", `/compare/${commit}...${tete}`)).status);
    } catch (e) {
      if (e.statut === 404) return false;
      throw e;
    }
  }

  /**
   * Crée un ticket par note et applique les modifications { chemin, base, texte, tentes }.
   * Une note déjà enregistrée (réponse perdue) n'est pas créée deux fois.
   * `avantEcriture` reçoit le commit et les fichiers sur le point d'arriver : une réponse perdue laisse ainsi une trace,
   * relue dans `tentes` ({ commit, envoye }) à l'essai suivant.
   * Rend l'état, les textes écrits et les conflits ({ sien, base }, sien null si le fichier n'est plus dans le dépôt).
   */
  async envoyer(notes, connu, modifs = [], avantEcriture = () => {}) {
    let etat = connu;
    for (let essai = 0; ; essai++) {
      etat = await this.lire(etat);
      const presents = new Set(etat.fichiers.filter((f) => estTicket(f.chemin)).map((f) => lireTicket(f.chemin, f.texte).ref));
      const depart = prochainNumero(etat.fichiers.map((f) => f.chemin));
      const crees = notes.filter((n) => !presents.has(n.ref)).map((n, i) => composer(n, depart + i));
      const actuels = new Map(etat.fichiers.map((f) => [f.chemin, f.texte]));
      const ecrites = new Map(), conflits = new Map();
      for (const m of modifs) {
        const sien = actuels.get(m.chemin) ?? null;
        let base = m.base;
        for (const t of m.tentes ?? []) if (await this.contient(t.commit, etat.tete)) base = t.envoye;
        const texte = sien === null ? null : reunir(base, m.texte, sien);
        if (texte === null) conflits.set(m.chemin, { sien, base });
        else ecrites.set(m.chemin, texte);
      }
      const changes = [...ecrites].filter(([c, t]) => actuels.get(c) !== t).map(([chemin, texte]) => ({ chemin, texte }));
      if (!crees.length && !changes.length) return { etat, ecrites, conflits };
      const noms = [...crees.map((c) => c.id), ...changes.map((c) => /T-\d+/.exec(c.chemin)[0])];
      try {
        await this.ecrire(etat, [...crees, ...changes], `Carnet : ${noms.join(", ")}`, (commit) => avantEcriture(commit, changes.map((c) => c.chemin)));
        // tête d'avant l'envoi : la prochaine lecture verra qu'elle a changé et relira tout
        const fichiers = [
          ...etat.fichiers.map((f) => (ecrites.has(f.chemin) && ecrites.get(f.chemin) !== f.texte ? { chemin: f.chemin, sha: null, texte: ecrites.get(f.chemin) } : f)),
          ...crees.map((c) => ({ chemin: c.chemin, sha: null, texte: c.texte })),
        ];
        return { etat: { ...etat, fichiers }, ecrites, conflits };
      } catch (e) {
        if (e.genre !== "conflit" || essai === 4) throw e;
      }
    }
  }
}
