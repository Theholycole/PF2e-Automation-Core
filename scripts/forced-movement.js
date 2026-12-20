// Forced movement in Foundry (pushes and pulls), on src/model/grid.js: the
// world the grid rules need (the scene's edge, walls, other creatures' spaces),
// and the token update. Content modules call api.forcedMovement.forcedMove.
//
// Core review 12-20:
// - Positions are the stored ones (_source), never an animation's.
// - Every creature counts as a blocker, hidden ones too (the stop reason stays the generic "occupied"), but only on the mover's Level and
//   overlapping it in height: one on another floor or 80 feet up doesn't stop it.
// - Walls are swept with the whole footprint (its centre and corners), on the mover's scene at its elevation. When that can't be checked —
//   no collision backend, a backend that throws, or the scene isn't the one on this client's canvas — nothing moves: the result says
//   manual, and a GM is told to place it by hand.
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
            // (a and b are the footprint's centres: the same offsets from each, the centre and the corners 1 pixel in.)
            const w = Number(token.width ?? 1) * size, h = Number(token.height ?? 1) * size;
            const offsets = [[0, 0], [-w / 2 + 1, -h / 2 + 1], [w / 2 - 1, -h / 2 + 1], [-w / 2 + 1, h / 2 - 1], [w / 2 - 1, h / 2 - 1]];
            try {
                return offsets.some(([dx, dy]) => Boolean(backend.testCollision({ x: a.x + dx, y: a.y + dy, elevation }, { x: b.x + dx, y: b.y + dy, elevation }, { type: "move", mode: "any" })));
            } catch (error) {
                throw new Unchecked(error?.message ?? "collision check failed");
            }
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
