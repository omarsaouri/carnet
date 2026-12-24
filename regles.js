// Refuse au moins tout ce que refuse le contrôle de confidentialité du dépôt (vérifié par tests/regles.test.mjs).
// Plus large que lui par endroits : toute adresse e-mail est refusée. Les logins interdits ne sont connus que du PC.
// Limite : un nom de personne ou un salaire dans une phrase ordinaire n'est pas reconnaissable.

const FICTIFS = "(?:users?|utilisateurs?|username|login|public|default|x+|me|moi|nom|prenom|prenom\\.nom|test|dev|runner|alice|bob|operateur|\\.\\.\\.)";

// Lettres accentuées comprises, comme \w en Python (en JavaScript \w s'arrête à l'ASCII).
const LETTRE = "\\p{L}\\p{N}_";

export const REGLES = {
  "une adresse SharePoint": /https?:\/\/(?!(?:example|exemple|contoso|tenant)[.-])[\p{L}\p{N}_\-]+\.sharepoint\.com/iu,
  "un chemin avec un nom d’utilisateur": new RegExp(
    `(?:[A-Z]:|/mnt/[a-z]|^|[^${LETTRE}.])[\\\\/]+Users[\\\\/]+(?!${FICTIFS}(?:[\\\\/"'\`\\s,;)]|$))(?![<%{$\\[*])[${LETTRE}.\\-]+`, "iu"),
  "une adresse e-mail": /[\p{L}\p{N}_.+\-]{1,64}@[\p{L}\p{N}_\-]+(?:\.[\p{L}\p{N}_\-]+)*\.[a-z]{2,}/iu,
  "un IBAN": /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){4,7}(?: ?[A-Z0-9]{1,3})?\b/,
  "un jeton ou une clé": /gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|sk-(?:ant-)?[\w-]{30,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|xox[abprs]-[\w-]{20,}/,
};

/** Noms des règles touchées, jamais le contenu trouvé. */
export const controler = (texte) =>
  Object.entries(REGLES).filter(([, r]) => texte.split(/\r?\n/).some((l) => r.test(l))).map(([nom]) => nom);
