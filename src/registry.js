// The family registry (docs/plan-model.md section 5). Content modules register
// the resolution kinds they handle and the compilers for their items; the
// Combat Simulator and the live layer ask the registry, never each module.
//
// One family per kind: registering a kind another module already owns throws,
// so a rule can never be resolved twice. Re-registering from the same module
// (a reload) replaces it.

import { validateSkeleton, readPlan } from "./model/plan.js";
import { validateChanges } from "./model/changes.js";
import { validateDecision } from "./model/decisions.js";
import { driveSync } from "./drive.js";

const modifiedOf = (document) => document?._stats?.modifiedTime ?? document?._source?._stats?.modifiedTime ?? "";
// (Core review 12-20, spec 8: a plan compiled with its creature's numbers — an aspect's DC — went stale when only the creature changed.
// The key holds the item, its creature (and that creature's token, for an unlinked one) as last modified, the options it was compiled
// with, and whatever the compiler names as its own inputs: compiler.cacheKey(item, options) → string.)
// (Core b3 review 12-20: options that can't be written down faithfully — a Set, a Map, a function, a cycle, an object that is neither plain
// nor a document — make the plan uncached: null. A document stands for itself by its uuid or id.)
function optionsKey(options) {
    const { noCache, ...rest } = options ?? {};
    let lossy = false;
    const seen = new Set();
    const walk = (value) => {
        if (lossy) return null;
        // (Core review 12-20, low: undefined and non-finite numbers would print as null — uncached.)
        if (value === null || typeof value === "string" || typeof value === "boolean") return value;
        if (typeof value === "number") { if (Number.isFinite(value)) return value; lossy = true; return null; }
        if (value === undefined) { lossy = true; return null; }
        if (typeof value !== "object") { lossy = true; return null; }
        if (seen.has(value)) { lossy = true; return null; }
        // (Each kind tagged, so an array, a plain object and a document never write the same.)
        if (Array.isArray(value)) { seen.add(value); const out = ["a", ...value.map(walk)]; seen.delete(value); return out; }
        if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
            const id = value.uuid ?? value.id;
            if (typeof id === "string" && id) return ["d", id];
            lossy = true;
            return null;
        }
        seen.add(value);
        const out = ["o", ...Object.keys(value).sort().map((key) => [key, walk(value[key])])];
        seen.delete(value);
        return out;
    };
    const written = JSON.stringify(walk(rest));
    return lossy ? null : written;
}
// The cache key, or null when the plan mustn't be cached. The compiler chosen is part of it (its module and name, or "none").
function itemKey(item, options = {}, compiler = null) {
    const options_ = optionsKey(options);
    if (options_ === null) return null;
    const id = item?.uuid ?? item?._id ?? item?.id ?? item?.name;
    const actor = item?.actor ?? item?.parent ?? null;
    const own = compiler?.cacheKey ? String(compiler.cacheKey(item, options) ?? "") : "";
    const chosen = compiler ? `${compiler.module}/${compiler.name ?? ""}` : "none";
    return [id, modifiedOf(item), actor?.uuid ?? "", modifiedOf(actor), modifiedOf(actor?.token), chosen, options_, own].map((part) => String(part).replaceAll("|", "\\|")).join("|");
}

export function createRegistry() {
    const families = new Map();
    const compilers = [];
    const planCache = new Map();
    // (Least recently used goes first past 1000 entries: a hit moves its entry to the end.)
    const remember = (key, value) => {
        if (key === null) return;
        planCache.delete(key);
        planCache.set(key, value);
        while (planCache.size > 1000) planCache.delete(planCache.keys().next().value);
    };
    const cached = (key) => {
        if (key === null || !planCache.has(key)) return undefined;
        const value = planCache.get(key);
        remember(key, value);
        return value;
    };

    function registerFamily(family) {
        if (!family || typeof family.kind !== "string" || !family.kind) throw new Error("A family needs a kind.");
        if (typeof family.module !== "string" || !family.module) throw new Error(`Family ${family.kind} needs the id of the module registering it.`);
        if (typeof family.resolve !== "function") throw new Error(`Family ${family.kind} needs a resolve function.`);
        if (family.steps !== undefined && typeof family.steps !== "function") throw new Error(`Family ${family.kind}'s steps must be a generator function.`);
        const existing = families.get(family.kind);
        if (existing && existing.module !== family.module) {
            throw new Error(`Resolution kind "${family.kind}" is already registered by ${existing.module}; ${family.module} can't register it too.`);
        }
        families.set(family.kind, Object.freeze({ ...family }));
    }

    function registerCompiler(compiler) {
        if (typeof compiler?.module !== "string" || typeof compiler.handles !== "function" || typeof compiler.compile !== "function") {
            throw new Error("A compiler needs module, handles(item) and compile(item, options) (which may return a Promise).");
        }
        const index = compilers.findIndex((entry) => entry.module === compiler.module && entry.name === compiler.name);
        if (index >= 0) compilers[index] = compiler;
        else compilers.push(compiler);
        planCache.clear();
    }

    const isPromise = (value) => typeof value?.then === "function";

    // The plan for an item from the first compiler that handles it, read in
    // version-13 form. null when no compiler handles it. A compiler whose
    // compile returns a Promise (the spell module's looks up referenced spells
    // first) needs preparePlan or preparePlans before planFor can answer.
    function planFor(item, options = {}) {
        const compiler = compilers.find((entry) => entry.handles(item));
        const key = itemKey(item, options, compiler);
        // (A compiler marked dynamic: never cached.)
        const caching = !options.noCache && !compiler?.dynamic;
        const hit = caching ? cached(key) : undefined;
        if (hit !== undefined) return hit;
        if (!compiler) {
            remember(key, null);
            return null;
        }
        const compiled = compiler.compile(item, options);
        if (isPromise(compiled)) {
            compiled.catch(() => {});
            throw new Error(`${compiler.module} compiles ${item?.name ?? "this item"} asynchronously: call registry.preparePlan(item) or preparePlans(items) first.`);
        }
        const result = { module: compiler.module, plan: readPlan(compiled) };
        if (!compiler.dynamic) remember(key, result);
        return result;
    }

    // Compiles (awaiting async compilers) and caches, so planFor answers
    // synchronously afterwards. Rejects if the compiler fails.
    async function preparePlan(item, options = {}) {
        const compiler = compilers.find((entry) => entry.handles(item));
        const key = itemKey(item, options, compiler);
        const hit = !options.noCache && !compiler?.dynamic ? cached(key) : undefined;
        if (hit !== undefined) return hit;
        const result = compiler ? { module: compiler.module, plan: readPlan(await compiler.compile(item, options)) } : null;
        if (!compiler?.dynamic) remember(key, result);
        return result;
    }

    // Several at once: [{ item, result } | { item, error }], one per item, in order.
    async function preparePlans(items, options = {}) {
        const settled = await Promise.allSettled(items.map((item) => preparePlan(item, options)));
        return settled.map((outcome, index) => (outcome.status === "fulfilled" ? { item: items[index], result: outcome.value } : { item: items[index], error: outcome.reason }));
    }

    // The skeleton plus the family's own payload checks.
    function validatePlan(plan) {
        const issues = validateSkeleton(plan);
        const family = families.get(plan?.resolution?.kind);
        if (family?.validate) {
            for (const issue of family.validate(plan.resolution) ?? []) issues.push(typeof issue === "string" ? { path: "resolution", message: issue } : issue);
        }
        return { ok: issues.length === 0, issues, registered: Boolean(family) };
    }

    function checkResult(family, result) {
        const issues = [...validateChanges(result?.changes)];
        (result?.decisions ?? []).forEach((decision, index) => {
            for (const issue of validateDecision(decision)) issues.push({ path: `decisions.${index}.${issue.path}`, message: issue.message });
        });
        if (issues.length) throw new Error(`${family.module} (${family.kind}) returned an invalid result: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
        return { degrees: {}, changes: [], decisions: [], records: [], ...result };
    }

    async function resolve(plan, context, io) {
        const read = readPlan(plan);
        const family = families.get(read?.resolution?.kind);
        if (!family) throw new Error(`No family is registered for resolution kind "${read?.resolution?.kind}".`);
        return checkResult(family, await family.resolve(read, context, io));
    }

    // The same resolution without awaiting io: for families with steps (the
    // Combat Simulator's engine is synchronous).
    function resolveSync(plan, context, io) {
        const read = readPlan(plan);
        const family = families.get(read?.resolution?.kind);
        if (!family) throw new Error(`No family is registered for resolution kind "${read?.resolution?.kind}".`);
        if (typeof family.steps !== "function") throw new Error(`${family.module} (${family.kind}) has no steps, so it can only resolve with resolve().`);
        return checkResult(family, driveSync(family.steps(read, context), io));
    }

    async function resolveEvent(record, event, context, io) {
        const family = families.get(record?.kind);
        if (!family?.resolveEvent) throw new Error(`No family resolves events for ongoing records of kind "${record?.kind}".`);
        return checkResult(family, await family.resolveEvent(record, event, context, io));
    }

    return {
        registerFamily,
        registerCompiler,
        planFor,
        preparePlan,
        preparePlans,
        validatePlan,
        resolve,
        resolveSync,
        resolveEvent,
        familyFor: (kind) => families.get(kind) ?? null,
        families: () => [...families.values()],
        clearCache: () => planCache.clear()
    };
}
