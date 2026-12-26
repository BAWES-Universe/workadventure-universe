/**
 * Words a person pastes that look like a key from a payment or service provider (`sk_live_…`, `sk_test_…`, a long bearer token). The
 * message box warns before such words are sent, and offers the safe form. Deliberately narrow: a missed one is caught on the server
 * too (bots/ai/KeyTools.ts), and a wrongly caught one only asks.
 */
const KEY_SHAPES = [
    /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/,
    // Where the run must hold a digit, so a class name or a placeholder is not taken for a key. Each look ahead is bounded,
    // so a long line of look-alikes costs a set amount at each place it is tried
    /\bsk-(?:proj-|ant-)?(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{24,}\b/,
    /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/,
    /\bglpat-(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{20,}/,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bAIza(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{35}/,
    /\b(?:gsk|r8)_(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{30,}\b/,
    /\bxai-(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{20,}\b/,
    // A Hugging Face token is often letters only, so no digit is asked of it
    /\bhf_[A-Za-z0-9]{30,}\b/,
    /\bwhsec_(?=[A-Za-z+/=]{0,200}\d)[A-Za-z0-9+/=]{24,}/,
    /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/,
    /\bBearer\s+(?=[A-Za-z._~+/=-]{0,200}\d)[A-Za-z0-9._~+/=-]{24,}/i,
];

export function looksLikeAKeyPastedWords(words: string): boolean {
    return KEY_SHAPES.some((shape) => shape.test(words));
}
