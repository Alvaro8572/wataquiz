import { Profanity } from "@2toad/profanity";

/* ------------------------------------------------------------------ */
/*  Chat censorship (Spanish + English, slang and evasions)           */
/* ------------------------------------------------------------------ */

export const CHAT_MAX_LENGTH = 200;

// Extra terms on top of the library's built-in Spanish/English lists.
// The built-in Spanish dictionary misses most Latin American slang.
const EXTRA_TERMS = [
  // Spanish / Rioplatense / LatAm insults and vulgarities
  "boludo", "boluda", "boludos", "boludas", "boludito", "boludita",
  "pelotudo", "pelotuda", "pelotudos", "pelotudas", "pelotudez", "pelotudeces",
  "forro", "forra", "forros", "forras", "forrito",
  "tarado", "tarada", "tarados", "taradas",
  "imbecil", "imbeciles", "estupido", "estupida", "estupidos", "estupidas",
  "idiota", "idiotas", "gil", "gila", "gilipollas", "capullo", "capulla",
  "sorete", "soretes", "tuje", "tujes", "orto", "ortos", "ojete", "ojetes",
  "conchudo", "conchuda", "concha", "conchita",
  "garcha", "garchada", "garchar", "garche", "garchando", "garchado",
  "pija", "pijudo", "pijuda", "chota", "choto", "pingo", "pinga",
  "poronga", "porongas", "pijas", "pijudo",
  "verga", "vergas", "vergazo", "vergudo", "vergon",
  "pendejo", "pendeja", "pendejos", "pendejas", "pendejada", "pendejadas",
  "mamada", "mamadas", "mamon", "mamona", "mamones",
  "cabron", "cabrona", "cabrones", "cabronas", "cabronada",
  "culero", "culera", "culeros", "culeras", "culear", "culeando", "culiado",
  "culiao", "culiada", "culito", "culazo", "culo", "culos",
  "chinga", "chingar", "chingada", "chingado", "chingados", "chingas",
  "hijueputa", "hijueputas", "hijoputa", "hijoputas", "hijoeputa",
  "malparido", "malparida", "malparidos", "gonorrea", "gonorreas",
  "carechimba", "careverga", "carepicha", "careculo",
  "marica", "maricon", "maricona", "mariconazo", "marico",
  "trolo", "trola", "puto", "puta", "putos", "putas",
  "putito", "putita", "putitos", "putitas", "putero", "putera", "putanero",
  "prostituta", "prostituto", "ramera", "zorra", "zorras", "perra", "perras",
  "mogolico", "mogolica", "mogolicos", "retrasado", "retrasada",
  "retrasados", "retrasadas", "subnormal", "subnormales",
  "cagon", "cagona", "cagones", "cagadas", "cagada", "cagar", "cagando",
  "cagarse", "mierda", "mierdas", "mierdoso", "mierdosa", "mierdita",
  "carajo", "carajos", "joder", "jodete", "jodido", "jodida", "jodidos",
  "jodidas", "joda",
  "coño", "cojones", "polla", "pollas", "pollon",
  "pajero", "pajera", "pajeros", "pajeras", "pajear", "pajeada",
  "chupapija", "chupapijas", "chupaverga", "chupavergas", "chupaculo",
  "chupaculos", "lameculos",
  "cornudo", "cornuda", "cornudos", "cornudas", "cuernudo",
  "pichula", "hueva", "huevas", "huevon", "huevona", "huevones",
  "webon", "webona", "webones", "huevada",
  // English
  "fuck", "fucks", "fucked", "fucker", "fuckers", "fucking",
  "motherfucker", "motherfuckers", "motherfucking",
  "shit", "shits", "shitty", "bullshit", "horseshit",
  "bitch", "bitches", "bitchy", "bastard", "bastards",
  "ass", "asses", "asshole", "assholes", "dumbass", "jackass",
  "dick", "dicks", "dickhead", "cock", "cocks", "cunt", "cunts",
  "whore", "whores", "slut", "sluts", "twat", "twats", "wanker",
  "prick", "pricks", "douche", "douchebag", "piss", "pissing",
  "nigger", "niggers", "nigga", "niggas", "faggot", "faggots",
  "retard", "retards", "retarded",
];

const TERMS: string[] = EXTRA_TERMS.filter(
  (term) => typeof term === "string" && term.length > 0
);

const profanity = new Profanity({
  languages: ["es", "en"],
  grawlix: "****",
  wholeWord: true,
  unicodeWordBoundaries: true,
});

try {
  profanity.addWords(TERMS);
} catch {
  /* ignore duplicated entries */
}

function normalizeCore(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[@]/g, "a")
    .replace(/[$]/g, "s")
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t");
}

function collapseRepeats(value: string): string {
  return value.replace(/(.)\1+/g, "$1");
}

const BANNED = new Set<string>();
for (const term of TERMS) {
  for (const part of term.split(/\s+/)) {
    if (!part) continue;
    BANNED.add(normalizeCore(part));
  }
}

function isBannedCore(core: string): boolean {
  const normalized = normalizeCore(core);
  if (!normalized) return false;
  if (BANNED.has(normalized)) return true;
  const collapsed = collapseRepeats(normalized);
  return BANNED.has(collapsed);
}

const CORE_CHAR = /[A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ@$]/;

function maskToken(token: string): string {
  const chars = Array.from(token);
  let first = -1;
  let last = -1;
  for (let i = 0; i < chars.length; i++) {
    if (CORE_CHAR.test(chars[i])) {
      if (first === -1) first = i;
      last = i;
    }
  }
  if (first === -1) return token;
  const span = chars.slice(first, last + 1).join("");
  const core = span.replace(/[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ@$]/g, "");
  if (!core || !isBannedCore(core)) return token;
  return (
    chars.slice(0, first).join("") + "****" + chars.slice(last + 1).join("")
  );
}

function coreLength(token: string): number {
  return token.replace(/[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ@$]/g, "").length;
}

/**
 * Sanitizes a chat message: strips control characters, collapses spaces,
 * truncates to maxLength, applies the library filter (es + en) and masks
 * evasion variants (leetspeak, accents, repeated letters, punctuation).
 */
export function sanitizeChatMessage(raw: string, maxLength = CHAT_MAX_LENGTH): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength)
    .trim();
  if (!cleaned) return "";

  let result = cleaned;
  try {
    result = profanity.censor(cleaned) ?? cleaned;
  } catch {
    result = cleaned;
  }

  // Mask single tokens and spaced-out letters ("p o r o n g a").
  const tokens = result.split(" ").map((token) => maskToken(token));
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    if (coreLength(tokens[i]) === 1) {
      let j = i;
      while (j < tokens.length && coreLength(tokens[j]) === 1) j++;
      if (j - i >= 3) {
        const joined = tokens
          .slice(i, j)
          .map((t) => t.replace(/[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ@$]/g, ""))
          .join("");
        if (isBannedCore(joined)) {
          out.push("****");
          i = j;
          continue;
        }
      }
    }
    out.push(tokens[i]);
    i++;
  }
  return out.join(" ");
}
