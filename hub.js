// Lecture et écriture du dépôt privé par l'API GitHub.
// Une écriture n'avance la branche que si elle n'a pas bougé depuis la lecture : rien n'est jamais écrasé.

import { composer, estTicket, lireTicket, prochainNumero } from "./ticket.js";

export class ErreurHub extends Error {
  constructor(genre, message) {
    super(message);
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
        : "Le jeton ne peut pas écrire. Il lui faut « Contents : Read and write ».");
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

  async ecrire(etat, fichiers, message) {
    const arbre = await this.api("POST", "/git/trees", {
      base_tree: etat.arbre,
      tree: fichiers.map((f) => ({ path: f.chemin, mode: "100644", type: "blob", content: f.texte })),
    });
    const commit = await this.api("POST", "/git/commits", { message, tree: arbre.sha, parents: [etat.tete] });
    await this.api("PATCH", `/git/refs/heads/${this.branche}`, { sha: commit.sha, force: false });
  }

  /** Crée un ticket par note. Une note déjà enregistrée (réponse perdue) n'est pas créée deux fois. */
  async envoyer(notes, connu) {
    let etat = connu;
    for (let essai = 0; ; essai++) {
      etat = await this.lire(etat);
      const presents = new Set(etat.fichiers.filter((f) => estTicket(f.chemin)).map((f) => lireTicket(f.chemin, f.texte).ref));
      const manquantes = notes.filter((n) => !presents.has(n.ref));
      if (!manquantes.length) return etat;
      const depart = prochainNumero(etat.fichiers.map((f) => f.chemin));
      const crees = manquantes.map((n, i) => composer(n, depart + i));
      try {
        await this.ecrire(etat, crees, `Carnet : ${crees.map((c) => c.id).join(", ")}`);
        // tête d'avant l'envoi : la prochaine lecture verra qu'elle a changé et relira tout
        return { ...etat, fichiers: [...etat.fichiers, ...crees.map((c) => ({ chemin: c.chemin, sha: null, texte: c.texte }))] };
      } catch (e) {
        if (e.genre !== "conflit" || essai === 4) throw e;
      }
    }
  }
}
