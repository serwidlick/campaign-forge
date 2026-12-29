/**
 * The words of a name, for telling whether two names are the same. Letters and
 * numbers of every script count; case, punctuation and the accents on Latin
 * letters do not. Accents and vowel marks elsewhere change the word (й, की),
 * so they stay. Empty for a name with no letters or numbers: callers must not
 * let two such names match each other.
 */
export function matchWords(text: string): string[] {
  const folded = text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/(?<=\p{Script=Latin}\p{M}*)\p{M}/gu, "")
    .normalize("NFKC");
  return folded.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
}
