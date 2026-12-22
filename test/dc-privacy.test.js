import test from "node:test";
import assert from "node:assert/strict";

import { fromSuite, redactDCText, redactionMode, suiteFlagged } from "../src/dc-privacy.js";

test("dc privacy: a monster's card hides every DC from players", () => {
    assert.equal(redactDCText("DC 33 basic Reflex save", "all"), "DC ? basic Reflex save");
    assert.equal(redactDCText("Athletics 25 vs DC 21: Success", "all"), "Athletics 25 vs DC ?: Success");
    assert.equal(redactDCText("Grab (DC 24, +14), or until it Escapes (DC: 24)", "all"), "Grab (DC ?, +14), or until it Escapes (DC: ?)");
    assert.equal(redactDCText("Fear (rank 1, DC 20)", "all"), "Fear (rank 1, DC ?)");
});

test("dc privacy: flat checks keep their DC", () => {
    assert.equal(redactDCText("Kobold: DC 11 flat check", "all"), "Kobold: DC 11 flat check");
    assert.equal(redactDCText("flat check DC 5 (concealed)", "all"), "flat check DC 5 (concealed)");
    assert.equal(redactDCText("Its flat check: 14, DC 15, a success", "all"), "Its flat check: 14, DC 15, a success");
    assert.equal(redactDCText("Flat check 12 against DC 11: still hits", "opposed"), "Flat check 12 against DC 11: still hits");
    assert.equal(redactDCText("A DC 11 flat check, then a DC 22 Will save.", "all"), "A DC 11 flat check, then a DC ? Will save.");
    // (Suite review 12-20: a flat check after a comma is the next DC's, not this one's.)
    assert.equal(redactDCText("Reflex DC 31, flat check DC 5", "all"), "Reflex DC ?, flat check DC 5");
    assert.equal(redactDCText("Basic Reflex save, DC 23", "all"), "Basic Reflex save, DC ?");
});

test("dc privacy: a player's card hides only what its roll is set against", () => {
    assert.equal(redactDCText("Demoralize 25 against DC 19 (Will): success", "opposed"), "Demoralize 25 against DC ? (Will): success");
    assert.equal(redactDCText("23 against the target's DC 30", "opposed"), "23 against the target's DC ?");
    assert.equal(redactDCText("rerolled: 18 vs. AC 22", "opposed"), "rerolled: 18 vs. AC ?");
    assert.equal(redactDCText("Fireball (rank 3, class DC 24)", "opposed"), "Fireball (rank 3, class DC 24)");
    assert.equal(redactDCText("DC 33 basic Reflex save", "opposed"), "DC 33 basic Reflex save");
    assert.equal(redactDCText("DC 33 basic Reflex save", null), "DC 33 basic Reflex save");
    // (Suite review 12-20: a listed creature's DC is the one the roll was set against.)
    assert.equal(redactDCText("Goblin (DC 31): success", "opposed"), "Goblin (DC ?): success");
    assert.equal(redactDCText("Goblin (DC 31): success", "all"), "Goblin (DC ?): success");
    assert.equal(redactDCText("Fireball (rank 3, class DC 24): cast", "opposed"), "Fireball (rank 3, class DC 24): cast");
    // (Elements close review 12-20: a flat check or flat-footed later in the line isn't this DC's.)
    for (const mode of ["all", "opposed"]) {
        assert.equal(redactDCText("Goblin (DC 31): flat-footed", mode), "Goblin (DC ?): flat-footed");
        assert.equal(redactDCText("Goblin (DC 31): flat check DC 5", mode), "Goblin (DC ?): flat check DC 5");
    }
    assert.equal(redactDCText("Reflex DC 31, flat check DC 5", "opposed"), "Reflex DC 31, flat check DC 5");
    assert.equal(redactDCText("DC 31 flat-footed until your next turn", "all"), "DC ? flat-footed until your next turn");
    assert.equal(redactDCText("DC 5 flat", "all"), "DC 5 flat");
    // (No DC: untouched; AC alone on a monster card is left.)
    assert.equal(redactDCText("Strike +12 against the target's AC", "all"), "Strike +12 against the target's AC");
});

test("dc privacy: text split across nodes (Elements close review 12-20)", async () => {
    const { redactPieces } = await import("../src/dc-privacy.js");
    assert.deepEqual(redactPieces(["Reflex save, ", "DC", " 23"], "all"), ["Reflex save, ", "DC", " ?"]);
    assert.deepEqual(redactPieces(["DC 2", "3 basic"], "all"), ["DC ?", " basic"]);
    assert.deepEqual(redactPieces(["Goblin (", "DC 31", "): ", "flat check DC 5"], "opposed"), ["Goblin (", "DC ?", "): ", "flat check DC 5"]);
    assert.deepEqual(redactPieces(["flat check ", "DC 5"], "all"), ["flat check ", "DC 5"]);
    assert.deepEqual(redactPieces(["no numbers"], "all"), ["no numbers"]);
    // (Core b1 review 12-20: a <br> between pieces (null) keeps the words apart; inline digits still join.)
    assert.deepEqual(redactPieces(["DC 31", null, "Reflex save"], "all"), ["DC ?", null, "Reflex save"]);
    assert.deepEqual(redactPieces(["Goblin", null, "DC 31"], "all"), ["Goblin", null, "DC ?"]);
    assert.deepEqual(redactPieces(["DC 3", "1"], "all"), ["DC ?", ""]);
});

test("dc privacy: who sees what", () => {
    assert.equal(redactionMode({ isGM: true }), null);
    assert.equal(redactionMode({ showDCs: true }), null);
    assert.equal(redactionMode({ enabled: false }), null);
    assert.equal(redactionMode({}), "all");
    assert.equal(redactionMode({ speakerHasPlayerOwner: true }), "opposed");
});

test("dc privacy: the suite's messages", () => {
    assert.equal(fromSuite("Error\n    at wireCard (https://x/modules/pf2e-automatic-ability-resolution/scripts/live.js:157:12)"), true);
    assert.equal(fromSuite("Error\n    at async roll (https://x/systems/pf2e/pf2e.mjs:1:1)"), false);
    assert.equal(suiteFlagged({ "pf2e-automatic-item-resolution": { card: {} } }), true);
    // (Suite review 12-20: the Elements module's cards.)
    assert.equal(suiteFlagged({ "pf2e-automatic-element-resolution": { card: { check: { dc: 23 } } } }), true);
    assert.equal(fromSuite("Error\n    at postPlan (https://x/modules/pf2e-automatic-element-resolution/scripts/cards.js:40:9)"), true);
    assert.equal(suiteFlagged({ pf2e: { context: {} }, "pf2e-automatic-item-resolution": {} }), false);
});

test("dc privacy: an alias-only card isn't its author's character's (Suite review 12-20)", async () => {
    const { speakerHasPlayerOwner } = await import("../scripts/dc-privacy.js");
    const character = { hasPlayerOwner: true };
    const owned = { hasPlayerOwner: true };
    globalThis.ChatMessage = { getSpeakerActor: (speaker) => (speaker?.actor === "hero" ? owned : null) };
    try {
        // (Foundry's speakerActor would give the author's character here.)
        assert.equal(speakerHasPlayerOwner({ speaker: { alias: "Elements" }, speakerActor: character }), false);
        assert.equal(speakerHasPlayerOwner({ speaker: { actor: "hero" }, speakerActor: owned }), true);
    } finally {
        delete globalThis.ChatMessage;
    }
});

test("dc privacy: Ability and Item check headings stay distinct from the adjacent title", async (t) => {
    const { redactElement } = await import("../scripts/dc-privacy.js");
    const { document, NodeFilter } = globalThis;
    t.after(() => {
        if (document === undefined) delete globalThis.document;
        else globalThis.document = document;
        if (NodeFilter === undefined) delete globalThis.NodeFilter;
        else globalThis.NodeFilter = NodeFilter;
    });
    const root = { tagName: "HEADER", querySelectorAll: () => [] };
    const title = { tagName: "STRONG", parentElement: root };
    const check = { tagName: "SPAN", parentElement: root, classList: { contains: (name) => name === "aar-check" } };
    const nodes = [
        { parentElement: title, nodeValue: "Avalanche Breath" },
        { parentElement: check, nodeValue: "DC 3" },
        { parentElement: check, nodeValue: "3 basic Reflex save" },
    ];
    globalThis.NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4 };
    globalThis.document = { createTreeWalker: () => {
        let i = 0;
        return { nextNode: () => nodes[i++] };
    } };
    redactElement(root, "all");
    assert.deepEqual(nodes.map((node) => node.nodeValue), ["Avalanche Breath", "DC ?", " basic Reflex save"]);
});

test("re-review 12-22: a long creature name before an opposed DC, a verb before a flat check's DC, a DC glued to a word in another node, tooltips", async () => {
    const { redactDCText, redactPieces } = await import("../src/dc-privacy.js");
    assert.equal(redactDCText("Thievery +12 against Goblin War Chanter's Perception DC 25: fails", "opposed"), "Thievery +12 against Goblin War Chanter's Perception DC ?: fails");
    assert.equal(redactDCText("Athletics 25 vs the ogre warrior's Fortitude DC 21", "opposed"), "Athletics 25 vs the ogre warrior's Fortitude DC ?");
    assert.equal(redactDCText("the flat check failed (12 vs DC 7)", "all"), "the flat check failed (12 vs DC 7)");
    assert.equal(redactDCText("Reflex DC 31, flat check DC 5", "all"), "Reflex DC ?, flat check DC 5");
    assert.deepEqual(redactPieces(["Breath", "DC 33 basic Reflex"], "all"), ["Breath", "DC ? basic Reflex"]);
    assert.deepEqual(redactPieces(["Reflex ", "DC", " 31"], "all"), ["Reflex ", "DC", " ?"]);
    const source = (await import("node:fs")).readFileSync(new URL("../scripts/dc-privacy.js", import.meta.url), "utf8");
    assert.match(source, /"data-tooltip-text"/);
    assert.match(source, /"data-tooltip-html"/);
});

test("Astra's 12-22 recheck 7: a compact DC after a separate bold word, and a tooltip's markup, are hidden", async () => {
    const { redactPieces: pieces, redactMarkup } = await import("../src/dc-privacy.js");
    assert.deepEqual(pieces(["Breath", "DC33"], "all"), ["Breath", "DC?"]);
    assert.deepEqual(pieces(["Breath", "", "DC33 Reflex"], "all"), ["Breath", "", "DC? Reflex"]);
    assert.equal(redactMarkup("Strike against AC <b>23</b>", "opposed"), "Strike against AC <b>?</b>");
    assert.equal(redactMarkup("<b>Breath</b>DC33", "all"), "<b>Breath</b>DC?");
    assert.equal(redactMarkup("Fortitude<br>DC 31", "all"), "Fortitude<br>DC ?");
    assert.equal(redactMarkup("no numbers <i>here</i>", "all"), "no numbers <i>here</i>");
});
