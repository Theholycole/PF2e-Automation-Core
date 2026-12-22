// (2026-11-21, Cole after a playtest: "Automation modules shouldn't reveal monster DCs to players when rolling".)
// The pure half of the core's DC privacy (scripts/dc-privacy.js wires it into Foundry's chat log).
//
// PF2e itself hides a DC from players unless the creature it belongs to has a player owner, or the
// world's metagame setting "Show DCs" is on. The suite's own cards ("DC 33 basic Reflex save",
// "Athletics 25 vs DC 21") are plain text, so they're redacted when a player's client renders them:
//
//   "all"      a card from a creature no player owns (a monster, a hazard, the environment): every DC.
//   "opposed"  a card from a player's creature: only a DC or AC the roll is set against ("14 vs DC 21",
//              "against the target's DC 19"), since that one is the other creature's. Its own DCs stay.
//
// Flat checks keep their DC either way: PF2e shows them, and the rules give them to the players.

// The suite's modules: a chat message one of them creates is redacted for players.
export const SUITE_MODULE_IDS = Object.freeze([
    "pf2e-resolution-core",
    "pf2e-automatic-ability-resolution",
    "pf2e-automatic-item-resolution",
    "pf2e-automatic-resolution",
    "pf2e-automatic-feat-resolution",
    "pf2e-automatic-kineticist-resolution",
    "pf2e-automatic-environment-resolution",
    "pf2e-automatic-element-resolution",
    "pf2e-e7-rules"
]);

export const HIDDEN_DC = "?";

/** Whether a stack trace (taken while a chat message is being created) runs through one of the suite's scripts. */
export function fromSuite(stack) {
    const text = String(stack ?? "");
    return SUITE_MODULE_IDS.some((id) => text.includes(`/modules/${id}/`));
}

/** Whether a message's flags say a suite module made it. */
export function suiteFlagged(flags) {
    if (!flags || typeof flags !== "object") return false;
    return SUITE_MODULE_IDS.some((id) => flags[id] && typeof flags[id] === "object" && Object.keys(flags[id]).length > 0);
}

/** "all", "opposed", or null (nothing hidden) for a player looking at a suite message. */
export function redactionMode({ isGM = false, showDCs = false, enabled = true, speakerHasPlayerOwner = false } = {}) {
    if (isGM || showDCs || !enabled) return null;
    return speakerHasPlayerOwner ? "opposed" : "all";
}

// A flat check bound to this DC: "flat check DC 5", "Its flat check: 14, DC 15", "flat check 12 against DC 11" (the words come right
// before it) or "DC 11 flat check", "DC 5 flat" (right after it). Suite review 12-20: only its own words count — not a flat check later in
// the line ("Goblin (DC 31): flat check DC 5", "Reflex DC 31, flat check DC 5") and not "flat-footed".
// (Re-review 12-22: a verb between may come too, "the flat check failed (12 vs DC 7)".)
const FLAT_BEFORE = /flat[\s-]*check\b(?:\s+(?:failed|fails|succeeded|succeeds|was|is|rolled|result))?[\s:(]*(?:\d+[\s,]*)?(?:(?:against|vs\.?)\s+)?$/i;
const FLAT_AFTER = /^[\s-]*flat(?![\s-]*footed)(?:[\s-]*check)?\b/i;
const isFlat = (text, start, end) => FLAT_BEFORE.test(text.slice(Math.max(0, start - 40), start)) || FLAT_AFTER.test(text.slice(end, end + 30));

// "DC 21", "DC: 21", "DC21".
const ANY_DC = /\bDC(\s*:?\s*)(\d+)\b/g;
// "vs DC 21", "against DC 21", "against the target's DC 19", "vs. AC 18", "against Kobold's Reflex DC 17".
// (Re-review 12-22: a creature's name of several words between, "against Goblin War Chanter's Perception DC 25" — up to eight words,
// never past punctuation.)
const OPPOSED = /\b(against|vs\.?|versus)(\s+(?:[^\s.;:,()]+\s+){0,8}?)(DC|AC)(\s*:?\s*)(\d+)\b/gi;
// "Goblin (DC 31): success", "Goblin (AC 18): hit".
const LISTED = /(\(\s*)(DC|AC)(\s*:?\s*)(\d+)(\s*\)\s*:)/gi;

/**
 * Where the numbers players shouldn't see are: [{ start, end }] over the text, each the digits of one DC or AC, each judged on its own.
 * mode: "all" | "opposed" | null.
 */
export function redactionRanges(text, mode) {
    if (!mode || typeof text !== "string" || !/\b(?:DC|AC)\s*:?\s*\d/i.test(text)) return [];
    const ranges = new Map();
    const add = (start, number) => ranges.set(start, { start, end: start + number.length });
    // (The number's place: the end of the match, less what follows it.)
    const scan = (pattern, after, kindAt, numberAt) => {
        for (const match of text.matchAll(pattern)) {
            const kind = String(match[kindAt]).toUpperCase();
            const number = match[numberAt];
            const tail = after ? match[after].length : 0;
            const end = match.index + match[0].length - tail;
            const start = end - number.length;
            if (kind === "DC" && isFlat(text, match.index, end)) continue;
            add(start, number);
        }
    };
    // A DC or AC the roll is set against, or a listed creature's: hidden in both modes.
    scan(OPPOSED, null, 3, 5);
    scan(LISTED, 5, 2, 4);
    if (mode === "all") {
        for (const match of text.matchAll(ANY_DC)) {
            const end = match.index + match[0].length;
            if (!isFlat(text, match.index, end)) add(end - match[2].length, match[2]);
        }
    }
    return [...ranges.values()].sort((a, b) => a.start - b.start);
}

/** A piece of text with the DCs players shouldn't see replaced by "?". mode: "all" | "opposed" | null. */
export function redactDCText(text, mode) {
    const ranges = redactionRanges(text, mode);
    if (!ranges.length) return text;
    let out = "", at = 0;
    for (const { start, end } of ranges) {
        out += text.slice(at, start) + HIDDEN_DC;
        at = end;
    }
    return out + text.slice(at);
}

/**
 * The same over text split across nodes ("<strong>DC</strong> 31", "DC <span>31</span>"): the pieces' new values, in order. The pieces are
 * read as one text; a hidden number's first piece takes the "?", and its digits in later pieces are dropped.
 */
export function redactPieces(pieces, mode) {
    // (Core b1 review 12-20: a null piece is a line break — <br> — read as one, so "DC 31", break, "Reflex save" stays two words.)
    // (Re-review 12-22: a piece that starts "DC"/"AC" right after a word in another node — "<strong>Breath</strong><span>DC 33</span>" — is
    // read with a space between, so "BreathDC" can't hide it; any card, not only the ability module's .aar-check.)
    // (The text just before a piece: the last piece with any, back to a line break.)
    const before = (index) => { for (let at = index - 1; at >= 0; at--) { if (pieces[at] == null) return ""; if (pieces[at]) return pieces[at]; } return ""; };
    // (Astra's 12-22 recheck 7: compact too — "<b>Breath</b>DC33", the digits right after "DC".)
    const glued = pieces.map((piece, index) => index > 0 && typeof piece === "string" && /^(?:DC|AC)(?![A-Za-z])/i.test(piece) && /[A-Za-z0-9]$/.test(before(index)));
    const joined = pieces.map((piece, index) => (glued[index] ? " " : "") + (piece ?? "\n")).join("");
    const ranges = redactionRanges(joined, mode);
    if (!ranges.length) return [...pieces];
    const out = [];
    let offset = 0;
    for (const [pieceIndex, piece] of pieces.entries()) {
        if (glued[pieceIndex]) offset += 1;
        if (piece === null || piece === undefined) {
            out.push(piece ?? null);
            offset += 1;
            continue;
        }
        let next = "";
        for (let index = 0; index < piece.length; index++) {
            const at = offset + index;
            const range = ranges.find((entry) => at >= entry.start && at < entry.end);
            if (!range) next += piece[index];
            else if (at === range.start) next += HIDDEN_DC;
        }
        out.push(next);
        offset += piece.length;
    }
    return out;
}


/**
 * (Astra's 12-22 recheck 7.) The same over an attribute holding markup — a data-tooltip-html "against AC <b>23</b>": its text between the
 * tags read as one (a line break or block tag a break), its tags kept as they were.
 */
export function redactMarkup(value, mode) {
    if (typeof value !== "string" || !value.includes("<")) return redactDCText(value, mode);
    const parts = value.split(/(<[^>]*>)/);
    const pieces = parts.map((part, index) => (index % 2 ? (/^<\/?(?:br|p|div|li|ul|ol|tr|td|th|h\d|section|hr)\b/i.test(part) ? null : "") : part));
    const next = redactPieces(pieces, mode);
    return parts.map((part, index) => (index % 2 ? part : next[index])).join("");
}
