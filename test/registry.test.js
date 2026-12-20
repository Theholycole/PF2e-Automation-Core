import test from "node:test";
import assert from "node:assert/strict";

import { createRegistry, createSeededRoller, makeDecision, missingServices } from "../src/index.js";

// A tiny save family, as a content module would register it.
const saveFamily = {
    kind: "save",
    module: "test-spells",
    validate: (resolution) => (resolution.check ? [] : ["A save needs a check."]),
    async resolve(plan, context, io) {
        const target = context.targets[0];
        const roll = io.roll("save", { modifier: 5, dc: 20 });
        const multiplier = { criticalSuccess: 0, success: 0.5, failure: 1, criticalFailure: 2 }[roll.degree];
        return {
            degrees: { [target]: roll.degree },
            changes: multiplier ? [{ op: "damage", target, instances: [{ type: "fire", amount: Math.floor(20 * multiplier) }] }] : [],
            decisions: [makeDecision({ id: "confirm", phase: "apply", question: "Apply?", options: [{ value: true, label: "Yes" }], default: true })]
        };
    }
};

test("one family per kind: another module can't take a kind over", () => {
    const registry = createRegistry();
    registry.registerFamily(saveFamily);
    assert.throws(() => registry.registerFamily({ ...saveFamily, module: "other-module" }), /already registered by test-spells/);
    registry.registerFamily({ ...saveFamily, validate: undefined });
    assert.equal(registry.familyFor("save").validate, undefined, "same module re-registers (a reload)");
    assert.throws(() => registry.registerFamily({ kind: "x", module: "m" }), /resolve/);
});

test("plans come from the first compiler that handles the item, cached", () => {
    const registry = createRegistry();
    let compiled = 0;
    registry.registerCompiler({ module: "test-spells", name: "spells", handles: (item) => item.type === "spell", compile: (item) => { compiled++; return { modelVersion: 12, source: { name: item.name }, resolution: { kind: "save", check: { statistic: "reflex" }, outcomes: {} } }; } });
    const spell = { _id: "a1", name: "Fireball", type: "spell" };
    const first = registry.planFor(spell);
    registry.planFor(spell);
    assert.equal(compiled, 1);
    assert.equal(first.module, "test-spells");
    assert.equal(first.plan.resolution.check.roll, "save", "read in version-13 form");
    assert.equal(registry.planFor({ _id: "f1", name: "Power Attack", type: "feat" }), null);
});

test("an async compiler: planFor asks for preparePlan; after it, planFor answers from the cache", async () => {
    const registry = createRegistry();
    let compiled = 0;
    const plan = (name) => ({ modelVersion: 12, source: { name }, resolution: { kind: "save", check: { statistic: "spell-attack" }, outcomes: {} } });
    registry.registerCompiler({ module: "spells", handles: (item) => item.type === "spell", compile: async (item) => { compiled++; if (item.name === "Broken") throw new Error("no text"); return plan(item.name); } });
    const ignition = { _id: "i1", name: "Ignition", type: "spell" };
    assert.throws(() => registry.planFor(ignition), /preparePlan/);
    const prepared = await registry.preparePlans([ignition, { _id: "b1", name: "Broken", type: "spell" }, { _id: "f1", name: "Feat", type: "feat" }]);
    assert.equal(prepared[0].result.plan.resolution.check.roll, "attack");
    assert.match(prepared[1].error.message, /no text/);
    assert.equal(prepared[2].result, null, "no compiler handles a feat");
    const before = compiled;
    assert.equal(registry.planFor(ignition).plan.source.name, "Ignition");
    assert.equal(await registry.preparePlan(ignition).then((result) => result.module), "spells");
    assert.equal(compiled, before, "both answered from the cache");
});

test("validatePlan adds the family's own checks", () => {
    const registry = createRegistry();
    registry.registerFamily(saveFamily);
    const good = registry.validatePlan({ modelVersion: 12, source: { name: "x" }, resolution: { kind: "save", check: {}, outcomes: {} } });
    assert.deepEqual([good.ok, good.registered], [true, true]);
    const bad = registry.validatePlan({ modelVersion: 12, source: { name: "x" }, resolution: { kind: "save", outcomes: {} } });
    assert.equal(bad.ok, false);
    assert.equal(registry.validatePlan({ modelVersion: 12, source: { name: "x" }, resolution: { kind: "unknown" } }).registered, false);
});

test("resolve runs the family with a seeded roller and checks what it returns", async () => {
    const registry = createRegistry();
    registry.registerFamily(saveFamily);
    let seed = 0.6;
    const io = { roll: createSeededRoller(() => seed).roll };
    const plan = { modelVersion: 12, source: { name: "Fireball" }, resolution: { kind: "save", check: { statistic: "reflex" }, outcomes: {} } };
    const result = await registry.resolve(plan, { targets: ["goblin"] }, io);
    // d20 = 13, +5 = 18 vs DC 20: failure, full damage.
    assert.equal(result.degrees.goblin, "failure");
    assert.deepEqual(result.changes, [{ op: "damage", target: "goblin", instances: [{ type: "fire", amount: 20 }] }]);
    assert.equal(result.decisions[0].phase, "apply");
    seed = 0.99;
    assert.deepEqual((await registry.resolve(plan, { targets: ["goblin"] }, io)).changes, [], "a critical success takes nothing");
});

test("a family returning a malformed change is caught, naming the module", async () => {
    const registry = createRegistry();
    registry.registerFamily({ kind: "broken", module: "sloppy-module", resolve: async () => ({ changes: [{ op: "heal", target: "x" }] }) });
    await assert.rejects(registry.resolve({ modelVersion: 13, source: { name: "x" }, resolution: { kind: "broken" } }, {}, {}), /sloppy-module \(broken\)/);
    await assert.rejects(registry.resolve({ modelVersion: 13, source: { name: "x" }, resolution: { kind: "nobody" } }, {}, {}), /No family/);
});

test("ongoing records resolve events through their family", async () => {
    const registry = createRegistry();
    registry.registerFamily({ kind: "aura", module: "abilities", resolve: async () => ({}), resolveEvent: async (record, event) => ({ changes: [{ op: "condition", target: event.actor, slug: "frightened", value: 1 }], record }) });
    const result = await registry.resolveEvent({ kind: "aura" }, { type: "start-turn", actor: "pc" }, {}, {});
    assert.equal(result.changes[0].slug, "frightened");
});

test("the roller handles fortune, misfortune, the d20 clamp and degree maps", () => {
    const rolls = [0.1, 0.9];
    let i = 0;
    const next = () => rolls[i++ % rolls.length];
    const roller = createSeededRoller(next);
    assert.equal(roller.roll("x", { fortune: true }).natural, 19);
    i = 0;
    assert.equal(roller.roll("x", { misfortune: true }).natural, 3);
    i = 0;
    assert.equal(roller.roll("x", { fortune: true, misfortune: true }).natural, 3, "they cancel: one roll");
    i = 0;
    assert.equal(roller.roll("x", { minimumNatural: 10 }).natural, 10);
    i = 0;
    assert.equal(roller.roll("x", { modifier: 20, dc: 20, degreeMap: { success: "criticalSuccess" } }).degree, "criticalSuccess");
});

test("missing context services are named", () => {
    assert.deepEqual(missingServices({ distance: () => 5 }, ["distance", "iwr"]), ["iwr"]);
});

// Core review 12-20, spec 8: a plan compiled with its creature's numbers follows the creature.
test("cached plans follow their creature, their options and the compiler's own inputs; a dynamic compiler is never cached", async () => {
    const registry = createRegistry();
    let compiled = 0;
    const actor = { uuid: "Actor.Aspect", _stats: { modifiedTime: 1 }, flags: { pf2e: { aspectDC: 27 } } };
    const plan = (dc) => ({ modelVersion: 12, source: { name: "Aftershock" }, resolution: { kind: "save", check: { statistic: "reflex", dc }, outcomes: {} } });
    registry.registerCompiler({ module: "ability", handles: (item) => item.type === "action", compile: async (item) => { compiled++; return plan(item.actor.flags.pf2e.aspectDC); } });
    const item = { uuid: "Actor.Aspect.Item.A", _stats: { modifiedTime: 1 }, type: "action", actor };
    const dc = async () => (await registry.preparePlan(item)).plan.resolution.check.dc;
    assert.equal(await dc(), 27);
    actor.flags.pf2e.aspectDC = 32;
    actor._stats.modifiedTime = 2; // (Foundry stamps every update to the creature.)
    assert.equal(await dc(), 32, "the creature changed, the item didn't");
    assert.equal(await dc(), 32);
    assert.equal(compiled, 2, "cached again once compiled for the new creature");
    // (An unlinked token's creature: its token's changes count too.)
    const tokenActor = { uuid: "Scene.s.Token.t.Actor.a", token: { _stats: { modifiedTime: 5 } }, flags: { pf2e: { aspectDC: 20 } } };
    const tokenItem = { uuid: "Scene.s.Token.t.Actor.a.Item.A", type: "action", actor: tokenActor };
    assert.equal((await registry.preparePlan(tokenItem)).plan.resolution.check.dc, 20);
    tokenActor.flags.pf2e.aspectDC = 24;
    tokenActor.token._stats.modifiedTime = 6;
    assert.equal((await registry.preparePlan(tokenItem)).plan.resolution.check.dc, 24);
    // (Compiled with other options: not the same plan.)
    const before = compiled;
    await registry.preparePlan(item, { rank: 3 });
    assert.equal(compiled, before + 1);
    // (A compiler's own inputs, and a dynamic compiler.)
    let level = 1, dynamicCount = 0;
    registry.registerCompiler({ module: "keyed", handles: (entry) => entry.type === "keyed", cacheKey: () => `level ${level}`, compile: () => plan(10 + level) });
    registry.registerCompiler({ module: "live", dynamic: true, handles: (entry) => entry.type === "live", compile: () => { dynamicCount++; return plan(1); } });
    const keyed = { uuid: "Item.k", type: "keyed" };
    assert.equal(registry.planFor(keyed).plan.resolution.check.dc, 11);
    level = 2;
    assert.equal(registry.planFor(keyed).plan.resolution.check.dc, 12);
    registry.planFor({ uuid: "Item.l", type: "live" });
    registry.planFor({ uuid: "Item.l", type: "live" });
    assert.equal(dynamicCount, 2);
});

// Core b3 review 12-20: the compiler chosen is part of the key; options that can't be written down aren't cached.
test("a cached plan is the chosen compiler's, and Sets, functions and cycles in the options skip the cache", async () => {
    const registry = createRegistry();
    const compiled = [];
    const plan = (name) => ({ modelVersion: 12, source: { name }, resolution: { kind: "save", check: { statistic: "reflex" }, outcomes: {} } });
    for (const name of ["A", "B"]) registry.registerCompiler({ module: name, handles: (item) => item.kind === name, compile: (item, options) => { compiled.push(`${name} ${[...(options.traits ?? [])].join(",")}`); return plan(name); } });
    const item = { uuid: "Item.a", kind: "A" };
    assert.equal(registry.planFor(item, { traits: new Set(["fire"]) }).module, "A");
    assert.equal(registry.planFor(item, { traits: new Set(["cold"]) }).module, "A");
    assert.deepEqual(compiled, ["A fire", "A cold"], "a Set isn't written down: compiled each time");
    item.kind = "B";
    assert.equal(registry.planFor(item).module, "B", "another compiler handles it now");
    assert.equal((await registry.preparePlan(item)).module, "B");
    item.kind = "none";
    assert.equal(registry.planFor(item), null, "no handler now");
    item.kind = "A";
    assert.equal(registry.planFor(item).module, "A", "and back");
    compiled.length = 0;
    registry.planFor(item, { pick: () => 1 });
    registry.planFor(item, { pick: () => 1 });
    const cycle = {}; cycle.self = cycle;
    registry.planFor(item, { cycle });
    registry.planFor(item, { cycle });
    assert.equal(compiled.length, 4, "callbacks and cycles: never cached");
    compiled.length = 0;
    registry.planFor(item, { rank: 3, traits: ["fire"] });
    registry.planFor(item, { traits: ["fire"], rank: 3 });
    assert.equal(compiled.length, 1, "plain options in any order: one key");
});

test("undefined and non-finite option values aren't cached; a document isn't the same key as its id as a string", () => {
    const registry = createRegistry();
    let compiled = 0;
    registry.registerCompiler({ module: "A", handles: () => true, compile: () => { compiled++; return { modelVersion: 12, source: { name: "A" }, resolution: { kind: "save", check: { statistic: "reflex" }, outcomes: {} } }; } });
    const item = { uuid: "Item.t" };
    for (const value of [undefined, NaN, Infinity]) registry.planFor(item, { value });
    assert.equal(compiled, 3);
    registry.planFor(item, { value: null });
    registry.planFor(item, { value: null });
    assert.equal(compiled, 4, "null is a plain value");
    class Doc { constructor(id) { this.uuid = id; } }
    registry.planFor(item, { target: new Doc("Actor.x") });
    registry.planFor(item, { target: "#Actor.x" });
    registry.planFor(item, { target: { $document: "Actor.x" } });
    assert.equal(compiled, 7);
});
