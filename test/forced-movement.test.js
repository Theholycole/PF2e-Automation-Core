// Core review 12-20, spec 4–5: pushes against hidden and other-floor creatures, walls swept with the footprint, unchecked walls, refused
// updates and stored (not animated) positions.
import test from "node:test";
import assert from "node:assert/strict";
import { forcedMove } from "../scripts/forced-movement.js";

function setup(mode) {
    const scene = { id: "battle", grid: { size: 100, distance: 5 }, dimensions: { sceneRect: { x: 0, y: 0, width: 900, height: 800 } } };
    const large = mode === "large side wall" || mode === "short wall 2x2";
    const huge = mode === "short wall 4x4";
    const mover = { id: "pc", name: "Hero", x: mode === "animation" ? 300 : 100, y: 100, _source: { x: 100, y: 100, elevation: 0, level: "ground" }, width: huge ? 4 : large ? 2 : 1, height: huge ? 4 : large ? 2 : 1, actor: {}, parent: scene,
        async update(change) { if (mode === "veto") return null; Object.assign(this._source, change); return this; } };
    const block = { id: "npc", x: 300, y: 100, _source: { x: 300, y: 100, elevation: mode === "80ft up" ? 80 : 0, level: mode === "upper floor" ? "tower" : "ground" }, actor: {}, width: 1, height: 1, hidden: mode === "hidden" };
    scene.tokens = [mover, ...(["hidden", "upper floor", "80ft up", "adjacent"].includes(mode) ? [block] : [])];
    globalThis.canvas = mode === "away GM" ? { scene: { id: "away" } } : { scene };
    globalThis.game = { user: { isGM: true } };
    const warned = [];
    globalThis.ui = { notifications: { warn: (text) => warned.push(text) } };
    // (Walls as segments on canvas.edges; the backend intersects a ray with them, as Foundry's does — an open door and a wall lower than
    // the mover's elevation don't block.)
    const walls = {
        wall: [{ a: { x: 200, y: 0 }, b: { x: 200, y: 800 } }],
        "large side wall": [{ a: { x: 300, y: 100 }, b: { x: 300, y: 195 } }],
        "short wall 4x4": [{ a: { x: 500, y: 200 }, b: { x: 500, y: 300 } }],
        "short wall 2x2": [{ a: { x: 350, y: 150 }, b: { x: 350, y: 250 } }],
        "open door": [{ a: { x: 200, y: 0 }, b: { x: 200, y: 800 }, open: true }],
        "low wall": [{ a: { x: 200, y: 0 }, b: { x: 200, y: 800 }, top: 5 }]
    }[mode] ?? [];
    if (mode === "low wall") mover._source.elevation = 10;
    const proper = (p, q, r, t) => { const c = (o, u, v) => (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x); return c(p, q, r) * c(p, q, t) < 0 && c(r, t, p) * c(r, t, q) < 0; };
    globalThis.CONFIG = { Canvas: { polygonBackends: { move: { testCollision(a, b) {
        if (mode === "throwing") throw new Error("no backend");
        return walls.some((w) => !w.open && !(w.top !== undefined && a.elevation > w.top) && proper(a, b, w.a, w.b));
    } } } } };
    if (mode !== "no geometry") globalThis.canvas.edges = new Map(walls.map((w, i) => [`w${i}`, { ...w, type: "wall", move: 20 }]));
    if (mode === "no backend") globalThis.CONFIG = {};
    return { scene, mover, warned, point: { x: 0, y: huge ? 300 : large ? 200 : 150 } };
}
const push = async (mode, feet = 10) => {
    const { mover, warned, point } = setup(mode);
    const result = await forcedMove(mover, { point, feet });
    return { result, at: [mover._source.x, mover._source.y], warned };
};

test("open ground: two squares", async () => {
    const { result, at } = await push("clear");
    assert.deepEqual([result.moved, at, result.squares], [true, [300, 100], 2]);
});

test("a hidden creature where it would land stops it beside it, with the generic reason", async () => {
    const { result, at } = await push("hidden");
    assert.notDeepEqual(at, [300, 100], "not onto the hidden creature");
    assert.equal(result.stoppedBy, "occupied");
    assert.equal(result.squares, Math.max(Math.abs(at[0] - 100), Math.abs(at[1] - 100)) / 100, "the squares it really went");
});

test("a creature on another floor or 80 feet up doesn't stop it", async () => {
    for (const mode of ["upper floor", "80ft up"]) {
        const { result, at } = await push(mode);
        assert.deepEqual([at, result.squares, result.stoppedBy], [[300, 100], 2, null], mode);
    }
});

test("a wall across part of a large creature stops it; a throwing or missing backend or another scene moves nothing and asks for placement by hand", async () => {
    const side = await push("large side wall");
    assert.equal(side.result.stoppedBy, "wall");
    assert.deepEqual(side.at, [100, 100]);
    for (const mode of ["throwing", "no backend", "away GM", "no geometry"]) {
        const { result, at, warned } = await push(mode);
        assert.deepEqual([result.moved, result.manual, at], [false, true, [100, 100]], mode);
        assert.match(warned[0], /Place it by hand/);
    }
});

test("a refused update isn't reported as a push; an animation's position isn't where it starts", async () => {
    const veto = await push("veto");
    assert.deepEqual([veto.result.moved, veto.result.stoppedBy, veto.at], [false, "refused", [100, 100]]);
    const anim = await push("animation");
    assert.deepEqual([anim.result.from, anim.at], [{ x: 100, y: 100 }, [300, 100]]);
});

test("a centre wall still stops it", async () => {
    const { result, at } = await push("wall");
    assert.deepEqual([result.moved, at, result.stoppedBy], [false, [100, 100], "wall"]);
});

// Core b2 review 12-20: a short wall between the rays.
test("a short wall across a large footprint stops it; an open door or a wall below its elevation doesn't", async () => {
    for (const mode of ["short wall 4x4", "short wall 2x2"]) {
        const { result, at } = await push(mode, 5);
        assert.deepEqual([result.moved, at, result.stoppedBy], [false, [100, 100], "wall"], mode);
    }
    for (const mode of ["open door", "low wall"]) {
        const { result, at } = await push(mode);
        assert.deepEqual([result.moved, at], [true, [300, 100]], mode);
    }
});
