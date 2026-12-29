/**
 * Words a person pastes that look like a key from a payment or service provider (`sk_live_…`, `sk_test_…`, a long bearer token). The
 * message box warns before such words are sent, and offers the safe form. Deliberately narrow: a missed one is caught on the server
 * too (bots/ai/KeyTools.ts), and a wrongly caught one only asks.
 */
export const KEY_SHAPES = [
    /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/,
    // Where a digit is asked for, it keeps a class name or a placeholder from being taken for a key. Each look ahead is
    // bounded, so a long line of look-alikes costs a set amount at each place it is tried.
    /\bsk-(?:proj-|ant-|svcacct-)(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{24,}\b/,
    // A bare `sk-`: one part of it, at least 8 long, mixes letters and digits, which a name made of words does not
    /\bsk-(?=[A-Za-z0-9_-]{0,200}?(?<![A-Za-z0-9])(?=[A-Za-z0-9]{8})(?=[A-Za-z]{0,200}\d)(?=\d{0,200}[A-Za-z]))[A-Za-z0-9_-]{24,}\b/,
    /\bsk_(?=[a-f]{0,200}\d)[a-f0-9]{40,}\b/,
    /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/,
    /\bglpat-(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{20,}/,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bASIA(?=[A-Z]{0,15}\d)[0-9A-Z]{16}\b/,
    /\bxapp-(?=[A-Za-z-]{0,200}\d)[A-Za-z0-9-]{30,}\b/,
    /\bnpm_(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{36,}\b/,
    /\bGOCSPX-[A-Za-z0-9_-]{28,}/,
    /\bya29\.[A-Za-z0-9_-]{30,}/,
    /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{30,}/,
    /\bntn_(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{40,}\b/,
    /\bsecret_(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{43}\b/,
    /\blin_(?:api|oauth)_[A-Za-z0-9]{32,}\b/,
    /\bAIza(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{35}/,
    /\b(?:gsk|r8)_(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{30,}\b/,
    /\bxai-(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{20,}\b/,
    // A Hugging Face token is often letters only, so no digit is asked of it
    /\bhf_[A-Za-z0-9]{30,}\b/,
    /\bwhsec_(?=[A-Za-z+/=]{0,200}\d)[A-Za-z0-9+/=]{24,}/,
    // The header alone is only talk about keys: a key has its body behind it
    /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,300}?[A-Za-z0-9+/]{40}/,
    // A token may be letters only. Words in capitals joined up (YOUR_ACCESS_TOKEN_GOES_HERE) are a placeholder
    /\b[Bb][Ee][Aa][Rr][Ee][Rr]\s+(?!(?:[A-Z]+[_-])+[A-Z]+(?![A-Za-z0-9_~+/=-]|\.[A-Za-z0-9_~+/=-]))[A-Za-z0-9._~+/=-]{24,}/,
];

export function looksLikeAKeyPastedWords(words: string): boolean {
    return KEY_SHAPES.some((shape) => shape.test(words));
}
