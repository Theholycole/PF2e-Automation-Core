// Forced movement in Foundry (pushes and pulls), on src/model/grid.js: the
// world the grid rules need (the scene's edge, walls, other creatures' spaces),
// and the token update. Content modules call api.forcedMovement.forcedMove.
//
// Core review 12-20:
// - Positions are the stored ones (_source), never an animation's.
// - Every creature counts as a blocker, hidden ones too (the stop reason stays the generic "occupied"), but only on the mover's Level and
//   overlapping it in height: one on another floor or 80 feet up doesn't stop it.
// - Walls are swept with the whole footprint (sweptBlocked: a ray for every wall crossing the swept area, plus centre and corners), on the
//   mover's scene at its elevation. When that can't be checked — no collision backend, a backend that throws, no wall geometry, or the
//   scene isn't the one on this client's canvas — nothing moves: the result says manual, and a GM is told to place it by hand.
// - The update is read back: refused or landing elsewhere is reported as it is, never as the planned move.

import { footprint, overlaps, planForcedMove } from "../src/model/grid.js";

class Unchecked extends Error {}

const stored = (token) => ({ x: Number(token._source?.x ?? token.x), y: Number(token._source?.y ?? token.y) });
const elevationOf = (token) => Number(token._source?.elevation ?? token.elevation ?? 0) || 0;
// (Its height in feet: its larger side, as PF2e reads a creature's space.)
const heightOf = (token, gridFeet) => Math.max(Number(token.width ?? 1), Number(token.height ?? 1)) * gridFeet;
const levelOf = (token) => token._source?.level ?? token.level ?? null;

export function sameSpaceInHeight(a, b, gridFeet) {
    const [lowA, lowB] = [elevationOf(a), elevationOf(b)];
    return lowA < lowB + heightOf(b, gridFeet) && lowB < lowA + heightOf(a, gridFeet);
}

// The walls' segments that block movement, from the canvas's edges (Foundry 12+); null when they can't be read.
function wallSegments() {
    const edges = globalThis.canvas?.edges;
    if (!edges || typeof edges.values !== "function") return null;
    const none = globalThis.CONST?.EDGE_SENSE_TYPES?.NONE ?? 0;
    return [...edges.values()].filter((edge) => edge?.a && edge?.b && edge.move !== none && !/Bounds$/.test(edge.type ?? "")).map((edge) => ({ a: { x: edge.a.x, y: edge.a.y }, b: { x: edge.b.x, y: edge.b.y } }));
}

// (Core b2 review 12-20: five rays missed a short wall between them. The footprint (1 pixel in) swept from a to b is a convex polygon;
// every wall segment crossing it gets its own ray, through the crossing, from the matching point of the footprint where it starts. The ray
// goes to the movement backend, so doors, one-way walls and wall heights are judged as Foundry judges them. The centre and corners too.)
const cross = (o, p, q) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
function hull(points) {
    const sorted = [...points].sort((p, q) => p.x - q.x || p.y - q.y);
    const half = (list) => list.reduce((out, point) => { while (out.length >= 2 && cross(out.at(-2), out.at(-1), point) <= 0) out.pop(); out.push(point); return out; }, []);
    const lower = half(sorted), upper = half([...sorted].reverse());
    return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}
// The part of segment a–b inside the convex polygon (counter-clockwise), as [t0, t1], or null (Cyrus–Beck).
function clip(a, b, polygon) {
    let t0 = 0, t1 = 1;
    const d = { x: b.x - a.x, y: b.y - a.y };
    for (let i = 0; i < polygon.length; i++) {
        const p = polygon[i], q = polygon[(i + 1) % polygon.length];
        const normal = { x: -(q.y - p.y), y: q.x - p.x }; // (inward for a counter-clockwise polygon)
        const num = normal.x * (a.x - p.x) + normal.y * (a.y - p.y);
        const den = normal.x * d.x + normal.y * d.y;
        if (den === 0) { if (num < 0) return null; continue; }
        const t = -num / den;
        if (den > 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
        if (t0 > t1) return null;
    }
    return [t0, t1];
}
export function sweptBlocked(a, b, w, h, segments, test) {
    const half = { x: w / 2 - 1, y: h / 2 - 1 };
    const d = { x: b.x - a.x, y: b.y - a.y };
    const offsets = [[0, 0], [-half.x, -half.y], [half.x, -half.y], [-half.x, half.y], [half.x, half.y]];
    if (offsets.some(([dx, dy]) => test({ x: a.x + dx, y: a.y + dy }, { x: b.x + dx, y: b.y + dy }))) return true;
    if (!d.x && !d.y) return false;
    const corners = offsets.slice(1).flatMap(([dx, dy]) => [{ x: a.x + dx, y: a.y + dy }, { x: b.x + dx, y: b.y + dy }]);
    const polygon = hull(corners);
    for (const segment of segments) {
        const range = clip(segment.a, segment.b, polygon);
        if (!range) continue;
        const t = (range[0] + range[1]) / 2;
        const point = { x: segment.a.x + (segment.b.x - segment.a.x) * t, y: segment.a.y + (segment.b.y - segment.a.y) * t };
        // (How far back along the move that point was still under the footprint where it started: s in [0, 1].)
        let low = 0, high = 1;
        for (const axis of ["x", "y"]) {
            const [min, max] = [a[axis] - half[axis], a[axis] + half[axis]];
            if (!d[axis]) { if (point[axis] < min || point[axis] > max) low = 2; continue; }
            const [s1, s2] = [(point[axis] - max) / d[axis], (point[axis] - min) / d[axis]];
            low = Math.max(low, Math.min(s1, s2)); high = Math.min(high, Math.max(s1, s2));
        }
        if (low > high) continue;
        const s = (low + high) / 2;
        const from = { x: point.x - d.x * s, y: point.y - d.y * s };
        if (test(from, { x: from.x + d.x, y: from.y + d.y })) return true;
    }
    return false;
}

function world(token) {
    const scene = token.parent;
    const size = scene.grid?.size ?? canvas.grid.size;
    const gridFeet = scene.grid?.distance ?? canvas.dimensions?.distance ?? 5;
    const rect = scene.dimensions?.sceneRect ?? null;
    const level = levelOf(token);
    const elevation = elevationOf(token);
    return {
        size,
        gridFeet,
        inside(x, y) {
            if (!rect) return true;
            const box = footprint(token, x, y, size);
            return box.x >= rect.x && box.y >= rect.y && box.x + box.w <= rect.x + rect.width && box.y + box.h <= rect.y + rect.height;
        },
        wall(a, b) {
            const backend = globalThis.CONFIG?.Canvas?.polygonBackends?.move;
            if (typeof backend?.testCollision !== "function") throw new Unchecked("no collision backend");
            if (!globalThis.canvas?.scene) throw new Unchecked("no canvas");
            if (globalThis.canvas.scene !== scene && globalThis.canvas.scene.id !== scene.id) throw new Unchecked("another scene");
            const edges = wallSegments();
            if (!edges) throw new Unchecked("no wall geometry");
            const w = Number(token.width ?? 1) * size, h = Number(token.height ?? 1) * size;
            const test = (from, to) => {
                try {
                    return Boolean(backend.testCollision({ ...from, elevation }, { ...to, elevation }, { type: "move", mode: "any" }));
                } catch (error) {
                    throw new Unchecked(error?.message ?? "collision check failed");
                }
            };
            return sweptBlocked(a, b, w, h, edges, test);
        },
        blockers(x, y) {
            const here = footprint(token, x, y, size);
            return [...scene.tokens]
                .filter((other) => other.id !== token.id && other.actor && (level === null || levelOf(other) === null || levelOf(other) === level) && sameSpaceInHeight(token, other, gridFeet))
                .map((other) => { const at = stored(other); return footprint(other, at.x, at.y, size); })
                .filter((box) => overlaps(here, box));
        }
    };
}

function tellManual(token, why) {
    try {
        if (globalThis.game?.user?.isGM) globalThis.ui?.notifications?.warn?.(`Forced movement: ${token.name ?? "the creature"} wasn't moved — walls couldn't be checked (${why}). Place it by hand.`);
    } catch {
        // (Only a notice.)
    }
}

// Moves a token by force, away from or toward a point, up to the feet given.
// Returns { moved, from, to, squares, stoppedBy, feetLeft, manual? }. to and squares are where it really is.
export async function forcedMove(tokenDoc, { point, direction = "away", feet, stopAt = null, reason = "" }) {
    const token = tokenDoc?.document ?? tokenDoc;
    if (!token?.parent || !point || !(Number(feet) > 0)) return { moved: false, reason: "nothing to move" };
    const size = token.parent.grid?.size ?? canvas.grid.size;
    const stop = stopAt ? (() => { const other = stopAt.document ?? stopAt; const at = stored(other); return footprint(other, at.x, at.y, size); })() : null;
    const from = stored(token);
    let plan;
    try {
        plan = planForcedMove({ width: token.width, height: token.height, x: from.x, y: from.y }, { point, direction, feet, stopAt: stop }, world(token));
    } catch (error) {
        if (!(error instanceof Unchecked)) throw error;
        tellManual(token, error.message);
        return { moved: false, manual: true, from, to: from, squares: 0, stoppedBy: "unchecked", feetLeft: Number(feet) };
    }
    if (plan.to.x === from.x && plan.to.y === from.y) return { moved: false, from, to: from, squares: 0, stoppedBy: plan.stoppedBy, feetLeft: plan.feetLeft };
    let result = null;
    try {
        result = await token.update({ x: plan.to.x, y: plan.to.y }, { teleport: true, animate: false, "pf2e-resolution-core": { forcedMovement: true, reason } });
    } catch {
        result = null;
    }
    const now = stored(token);
    const landed = now.x === plan.to.x && now.y === plan.to.y;
    if (!result || !landed) {
        const moved = now.x !== from.x || now.y !== from.y;
        return { moved, from, to: now, squares: Math.round(Math.max(Math.abs(now.x - from.x), Math.abs(now.y - from.y)) / size), stoppedBy: moved ? plan.stoppedBy : "refused", feetLeft: plan.feetLeft };
    }
    return { moved: true, from, ...plan };
}
