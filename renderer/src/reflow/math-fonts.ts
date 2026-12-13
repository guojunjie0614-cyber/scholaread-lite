/** MathTime fonts are common in IEEE PDFs alongside Computer Modern; AdvP4C4E, AdvPSMP and AdvPi are Elsevier's math sets. */
export const MATH_FONT = /CM(?:MI|SY|EX|R|SS|TI)\d|LMMath|LMSymbol|LMRoman|LMExtension|MathJax|STIX|Symbol|Euclid|MTSYN?|MTEX|R?MTMI|AdvP4C4E|AdvPSMP|AdvPi\d/i;
export const MATH_SYMBOL = /[=×∗∑∏∫√≈≠≤≥±∞∂∇α-ωΓΔΘΛΞΠΣΦΨΩ∈∉⊂⊃∪∩∀∃]/;
export const MATH_EXTENSION_FONT = /CMEX|LMExtension|MTEX/i;
// Theses and books number by chapter: (4.1), (2-1).
export const EQUATION_NUMBER = /^\(\s*\d{1,3}(?:[.\-–]\d{1,3})?[a-z]?\s*\)$/i;
