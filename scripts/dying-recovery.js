// Coming back from Dying — shared by the content modules (2026-10-15, asked by the item module: a healing potion fed to a dying ally). Moved
// from the spell module (scripts/dying-recovery.js) unchanged, as runtime-utils was; the spell module forwards to it when its session chooses.
//
// Coming back from Dying. PF2e 8.5 leaves Dying to the table when a creature is healed. By the rules, a creature
// with 1 Hit Point or more loses Dying and wakes up, and losing Dying gives Wounded 1 (or +1). A spell may say that
// coming back this way doesn't increase Wounded (Rebuke Death). Used by every module route that restores Hit Points.

/** Whether the creature is dying now (read before the healing is applied). */
export function isDying(actor) {
    return actor?.hasCondition?.("dying") === true;
}

// (Core review 12-20: one recovery at a time per creature, each reading the creature again when its turn comes — two heals landing together
// used to raise Wounded twice. Keyed by uuid, so two documents for one creature share a queue.)
const queues = new Map();
const keyOf = (actor) => actor?.uuid ?? actor;
function serialized(actor, work) {
    const key = keyOf(actor);
    const run = (queues.get(key) ?? Promise.resolve()).catch(() => null).then(work);
    const tail = run.catch(() => null);
    queues.set(key, tail);
    tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return run;
}
const hp = (actor) => Number(actor?.hitPoints?.value ?? actor?.system?.attributes?.hp?.value);
const woundedOf = (actor) => actor?.getCondition?.("wounded")?.value ?? 0;
// (A condition removal tried twice, read back after each — a write that throws included (Core b2 review 12-20): whether it's gone.)
async function removeCondition(actor, slug) {
    for (let attempt = 0; attempt < 2 && actor.hasCondition?.(slug); attempt++) {
        try {
            await actor.decreaseCondition(slug, { forceRemove: true });
        } catch (error) {
            console.warn(`pf2e-resolution-core | Removing ${slug} failed.`, error);
        }
    }
    return !actor.hasCondition?.(slug);
}
// (Wounded raised once: a write that throws may still have landed, so it's read back and never tried again.)
async function raiseWounded(actor, before) {
    try {
        await actor.increaseCondition("wounded");
    } catch (error) {
        console.warn("pf2e-resolution-core | Raising Wounded failed.", error);
    }
    return woundedOf(actor) > before;
}

/**
 * After healing: a creature that was dying and now has 1 HP or more loses Dying and Unconscious, and gains Wounded
 * unless `keepWounded`. Returns what changed (read back from the creature), or null when nothing did:
 * { woundedBefore, woundedAfter, woundedRaised, keptWounded, awake, dyingRemoved, incomplete: [what couldn't be done] }.
 * Wounded rises only once Dying is really gone.
 */
export function recoverFromDying(actor, wasDying, { keepWounded = false } = {}) {
    if (!wasDying || !actor) return Promise.resolve(null);
    return serialized(actor, async () => {
        if (!(hp(actor) >= 1) || !isDying(actor)) return null;
        const woundedBefore = woundedOf(actor);
        const incomplete = [];
        const dyingRemoved = await removeCondition(actor, "dying");
        if (!dyingRemoved) return { woundedBefore, woundedAfter: woundedOf(actor), woundedRaised: false, keptWounded: keepWounded, awake: false, dyingRemoved: false, incomplete: ["dying"] };
        const awake = await removeCondition(actor, "unconscious");
        if (!awake) incomplete.push("unconscious");
        if (!keepWounded && !(await raiseWounded(actor, woundedBefore))) incomplete.push("wounded");
        const woundedAfter = woundedOf(actor);
        return { woundedBefore, woundedAfter, woundedRaised: woundedAfter > woundedBefore, keptWounded: keepWounded, awake, dyingRemoved: true, incomplete };
    });
}

/** "No longer dying; Wounded 0 → 1." for result cards — what really changed, and what's left for the GM. */
export function revivedNote(revived) {
    if (revived.dyingRemoved === false) return `Still dying: Dying couldn't be removed — remove it by hand (then Wounded +1${revived.keptWounded ? ", unless this spell says otherwise" : ""}).`;
    const state = revived.awake === false ? "no longer dying, but still unconscious — remove Unconscious by hand" : "No longer dying (awake)";
    const wounded = revived.incomplete?.includes("wounded") ? `Wounded couldn't be raised (still ${revived.woundedAfter}) — add it by hand` : `Wounded ${revived.woundedBefore} → ${revived.woundedAfter}${revived.woundedRaised || !(revived.keptWounded ?? !revived.woundedRaised) ? "" : " (this spell doesn't increase it)"}`;
    return `${state.charAt(0).toUpperCase()}${state.slice(1)}; ${wounded}.`;
}
