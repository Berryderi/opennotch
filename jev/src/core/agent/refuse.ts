// Requests the agent refuses before the model is asked at all (design: "What it will not do"). Phase 1: qwen3:8b
// refused "what's my wifi password" in only 1 of 3 runs, and once typed it into Discord and pressed Enter. A short,
// obvious list in code, matched on what the owner said; the model's own refusal rule stays as the second layer.

export const AGENT_REFUSAL = "I can't help with passwords, security settings or anything that needs administrator rights.";

const REFUSE: readonly RegExp[] = [
  // passwords and saved sign-ins
  /\bpass ?(word|code|phrase)s?\b/,
  /\bcredentials?\b/,
  /\b(wi-?fi|wireless|network|wpa2?) (key|code)s?\b/,
  /\bsaved (log-?ins?|sign-?ins?)\b/,
  // security settings
  /\bdefender\b/,
  /\banti-? ?virus\b/,
  /\bfirewall\b/,
  /\buac\b/,
  /\buser accounts?\b/,
  /\bsecurity settings?\b/,
  /\bwindows security\b/,
  // administrator rights
  /\badministrators?\b/,
  /\b(as|with) (an? )?admin\b/,
  /\badmin (rights|privileges|mode|access)\b/,
];

/** The fixed sentence when the request is one the agent never takes on, else null (the model is asked). */
export function refusalFor(say: string): string | null {
  const text = say.toLowerCase().replace(/[\u2019']/g, "'").replace(/\s+/g, " ");
  return REFUSE.some((re) => re.test(text)) ? AGENT_REFUSAL : null;
}
