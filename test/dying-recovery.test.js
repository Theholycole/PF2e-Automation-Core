// Core review 12-20, standards 1: overlapping heals raise Wounded once; a refused removal raises nothing and says so.
import test from "node:test";
import assert from "node:assert/strict";
import { recoverFromDying, revivedNote } from "../scripts/dying-recovery.js";

function creature({ veto = [], uuid = `Actor.${Math.random()}`, wounded = 0 } = {}) {
    const conditions = { dying: 1, unconscious: 1, wounded };
    return {
        uuid, conditions, hitPoints: { value: 10 },
        hasCondition: (slug) => Boolean(conditions[slug]),
        getCondition: (slug) => (conditions[slug] ? { value: conditions[slug] } : null),
        decreaseCondition: async (slug) => { await new Promise((resolve) => setTimeout(resolve, 2)); if (!veto.includes(slug)) conditions[slug] = 0; },
        increaseCondition: async (slug) => { await new Promise((resolve) => setTimeout(resolve, 1)); if (!veto.includes(slug)) conditions[slug] += 1; }
    };
}

test("one recovery: Dying and Unconscious go, Wounded 0 → 1", async () => {
    const actor = creature();
    const revived = await recoverFromDying(actor, true);
    assert.deepEqual(actor.conditions, { dying: 0, unconscious: 0, wounded: 1 });
    assert.equal(revivedNote(revived), "No longer dying (awake); Wounded 0 → 1.");
});

test("two heals at once (an Item and an Ability heal): Wounded rises once; the second finds nothing to do", async () => {
    const actor = creature();
    const twin = { ...actor, conditions: actor.conditions }; // (another document for the same creature: the same uuid)
    const [a, b] = await Promise.all([recoverFromDying(actor, true), recoverFromDying(twin, true)]);
    assert.deepEqual(actor.conditions, { dying: 0, unconscious: 0, wounded: 1 });
    assert.ok(a);
    assert.equal(b, null);
});

test("keepWounded: Dying goes, Wounded stays", async () => {
    const actor = creature({ wounded: 1 });
    const revived = await recoverFromDying(actor, true, { keepWounded: true });
    assert.equal(actor.conditions.wounded, 1);
    assert.equal(revivedNote(revived), "No longer dying (awake); Wounded 1 → 1 (this spell doesn't increase it).");
});

test("a refused Dying removal: no Wounded, not called awake, and the note says what's left", async () => {
    const actor = creature({ veto: ["dying"] });
    const revived = await recoverFromDying(actor, true);
    assert.deepEqual(actor.conditions, { dying: 1, unconscious: 1, wounded: 0 });
    assert.equal(revived.dyingRemoved, false);
    assert.match(revivedNote(revived), /^Still dying/);
});

test("a refused Unconscious or Wounded change is reported, not claimed", async () => {
    const sleepy = creature({ veto: ["unconscious"] });
    const revived = await recoverFromDying(sleepy, true);
    assert.equal(revived.awake, false);
    assert.match(revivedNote(revived), /still unconscious/);
    const stuck = creature({ veto: ["wounded"] });
    const note = revivedNote(await recoverFromDying(stuck, true));
    assert.match(note, /Wounded couldn't be raised \(still 0\)/);
});

test("older result objects still read", () => {
    assert.equal(revivedNote({ woundedBefore: 0, woundedAfter: 1, woundedRaised: true }), "No longer dying (awake); Wounded 0 → 1.");
    assert.equal(revivedNote({ woundedBefore: 1, woundedAfter: 1, woundedRaised: false }), "No longer dying (awake); Wounded 1 → 1 (this spell doesn't increase it).");
});

// Core b2 review 12-20: a condition write that throws — before or after it lands — never strands the creature or raises Wounded twice.
test("thrown condition writes: read back, carry on, report, and never raise Wounded twice", async () => {
    const make = (onCall) => {
        const conditions = { dying: 1, unconscious: 1, wounded: 0 };
        let woundedCalls = 0;
        const actor = {
            uuid: `Actor.throw.${Math.random()}`, conditions, hitPoints: { value: 10 },
            hasCondition: (slug) => Boolean(conditions[slug]),
            getCondition: (slug) => (conditions[slug] ? { value: conditions[slug] } : null),
            decreaseCondition: async (slug) => onCall(slug, "before", () => { conditions[slug] = 0; }),
            increaseCondition: async (slug) => { woundedCalls++; return onCall(slug, "before", () => { conditions[slug] += 1; }); }
        };
        return { actor, conditions, calls: () => woundedCalls };
    };
    // (when: "before" throws without landing; "after" lands, then throws.)
    const throwing = (target, when) => (slug, _phase, land) => { if (slug !== target) return land(); if (when === "after") land(); throw new Error(`${slug} ${when}`); };
    for (const when of ["before", "after"]) {
        const dying = make(throwing("dying", when));
        const result = await recoverFromDying(dying.actor, true);
        if (when === "before") assert.deepEqual([result.dyingRemoved, dying.conditions.wounded, result.incomplete], [false, 0, ["dying"]], "Dying refused: nothing else changes");
        else assert.deepEqual([result.dyingRemoved, result.awake, dying.conditions.wounded], [true, true, 1], "Dying gone despite the throw: carries on");

        const unconscious = make(throwing("unconscious", when));
        const r2 = await recoverFromDying(unconscious.actor, true);
        assert.equal(unconscious.conditions.wounded, 1, `Wounded still raised (unconscious ${when})`);
        assert.equal(r2.awake, when === "after");
        if (when === "before") assert.match(revivedNote(r2), /still unconscious/);

        const wounded = make(throwing("wounded", when));
        const r3 = await recoverFromDying(wounded.actor, true);
        assert.equal(wounded.calls(), 1, "Wounded tried once");
        assert.equal(wounded.conditions.wounded, when === "after" ? 1 : 0);
        assert.deepEqual(r3.incomplete, when === "after" ? [] : ["wounded"]);
        assert.equal(await recoverFromDying(wounded.actor, true), null, "a retry changes nothing");
        assert.equal(wounded.conditions.wounded, when === "after" ? 1 : 0);
    }
});
