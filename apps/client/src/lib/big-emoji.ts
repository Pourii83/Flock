// A message of one to three emojis and nothing else is drawn large and without a bubble, like Telegram
// (Flock Issues). Written out instead of \p{Emoji}, which the Android engine doesn't know: that class
// also takes in digits, and signs such as © that are drawn as text.
const MODIFIER = '[\\u{1F3FB}-\\u{1F3FF}]';
const FLAG = '[\\u{1F1E6}-\\u{1F1FF}]{2}';
const KEYCAP = '[0-9#*]\\uFE0F?\\u20E3';
/** Older signs that are emojis on their own; the others there only with the emoji mark (U+FE0F) after them. */
const OLD =
  '[\\u231A\\u231B\\u23E9-\\u23EC\\u23F0\\u23F3\\u25FD\\u25FE\\u2614\\u2615\\u2648-\\u2653\\u267F\\u2693\\u26A1\\u26AA\\u26AB\\u26BD\\u26BE\\u26C4\\u26C5\\u26CE\\u26D4\\u26EA\\u26F2\\u26F3\\u26F5\\u26FA\\u26FD\\u2705\\u270A\\u270B\\u2728\\u274C\\u274E\\u2753-\\u2755\\u2757\\u2764\\u2795-\\u2797\\u27B0\\u27BF\\u2B1B\\u2B1C\\u2B50\\u2B55]';
const MARKED = '[\\u00A9\\u00AE\\u203C-\\u3299](?=\\uFE0F|[\\u{1F3FB}-\\u{1F3FF}])';
const ONE = `(?:[\\u{1F000}-\\u{1F1E5}\\u{1F200}-\\u{1F3FA}\\u{1F400}-\\u{1FAFF}]|${OLD}|${MARKED})(?:${MODIFIER}|\\uFE0F)?(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?`;
/** Also emojis joined into one (a family, a profession); a gender or medical sign may come without its mark. */
const EMOJI = `(?:${FLAG}|${KEYCAP}|${ONE}(?:\\u200D(?:${ONE}|[\\u2640\\u2642\\u2695-\\u2697\\u2708\\u27A1\\u2B1B]\\uFE0F?))*)`;
const ONLY = new RegExp(`^(?:${EMOJI}\\s*){1,3}$`, 'u');
const EACH = new RegExp(EMOJI, 'gu');

/** How many emojis the text is made of, when it is one to three and nothing else; 0 otherwise. */
export function bigEmojis(text: string): number {
  const body = text.trim();
  // Longest: three families with skin tones. Anything longer isn't worth the look.
  if (!body || body.length > 120 || !ONLY.test(body)) return 0;
  return body.match(EACH)?.length ?? 0;
}
