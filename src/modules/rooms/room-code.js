import { randomInt } from "node:crypto";
import { CODE_ALPHABET, CODE_LENGTH } from "../../shared/rules.js";
export function randomCode() {
    return Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
}
export function uniqueCode(isTaken) {
    for (let attempt = 0; attempt < 100; attempt++) {
        const code = randomCode();
        if (!isTaken(code))
            return code;
    }
    throw new Error("No free room code found");
}
/** Accepts what people really type: lower case, spaces and dashes. Returns "" when it cannot be a code. */
export function normalizeCode(raw) {
    const code = raw.toUpperCase().replace(/[\s-]/g, "");
    return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : "";
}
//# sourceMappingURL=room-code.js.map