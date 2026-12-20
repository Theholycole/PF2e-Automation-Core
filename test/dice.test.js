// (Recheck 47) Nested flavor: the outer words added to the inner.
import test from "node:test";
import assert from "node:assert/strict";
import { parseDamage } from "../src/model/dice.js";

test("an outer flavor adds to an inner one: electricity splash", () => {
    assert.deepEqual(parseDamage("(1[splash])[electricity]").map(({ type, category }) => [type, category]), [["electricity", "splash"]]);
});
