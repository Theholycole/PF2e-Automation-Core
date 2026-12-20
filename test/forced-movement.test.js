// Core review 12-20, spec 4–5: pushes against hidden and other-floor creatures, walls swept with the footprint, unchecked walls, refused
// updates and stored (not animated) positions.
import test from "node:test";
import assert from "node:assert/strict";
import { forcedMove } from "../scripts/forced-movement.js";

function setup(mode) {
    const scene = { id: "battle", grid: { size: 100, distance: 5 }, dimensions: { sceneRect: { x: 0, y: 0, width: 900, height: 800 } } };
    const large = mode === "large side wall";
    const mover = { id: "pc", name: "Hero", x: mode === "animation" ? 300 : 100, y: 100, _source: { x: 100, y: 100, elevation: 0, level: "ground" }, width: large ? 2 : 1, height: large ? 2 : 1, actor: {}, parent: scene,
        async update(change) { if (mode === "veto") return null; Object.assign(this._source, change); return this; } };
    const block = { id: "npc", x: 300, y: 100, _source: { x: 300, y: 100, elevation: mode === "80ft up" ? 80 : 0, level: mode === "upper floor" ? "tower" : "ground" }, actor: {}, width: 1, height: 1, hidden: mode === "hidden" };
    scene.tokens = [mover, ...(["hidden", "upper floor", "80ft up", "adjacent"].includes(mode) ? [block] : [])];
    globalThis.canvas = mode === "away GM" ? { scene: { id: "away" } } : { scene };
    globalThis.game = { user: { isGM: true } };
    const warned = [];
    globalThis.ui = { notifications: { warn: (text) => warned.push(text) } };
    globalThis.CONFIG = { Canvas: { polygonBackends: { move: { testCollision(a, b) {
        if (mode === "throwing") throw new Error("no backend");
        if (mode === "large side wall") return a.y < 195 && a.x <= 300 && b.x >= 300;
        return mode === "wall" && a.x < 200 && b.x >= 200;
    } } } } };
    if (mode === "no backend") globalThis.CONFIG = {};
    return { scene, mover, warned, point: { x: 0, y: large ? 200 : 150 } };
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
    for (const mode of ["throwing", "no backend", "away GM"]) {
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
