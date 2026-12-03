import { describe, expect, it } from "vitest";
import { activeBucketMods } from "../src/tools/character/active-mods.js";
import { computeCoreStats } from "../src/tools/character/core.js";
import type { CharData } from "../src/tools/character/types.js";
import { INDEX } from "./fixtures/character-edition-helpers.js";
import { BASE } from "./fixtures/combat-helpers.js";

/**
 * active-mods.test.ts — `activeBucketMods` is computed once per parse. Five
 * consumers (save and ability-check bonuses, skills, initiative, save
 * advantages) share one result per `core` (2026-11-20 deferred minor).
 */
const core = (mods: unknown[]) =>
  computeCoreStats({ ...BASE, inventory: [], classSpells: [], spells: {}, modifiers: { race: mods } } as unknown as CharData, INDEX);

describe("activeBucketMods", () => {
  it("returns the same result for the same core, without recomputing", () => {
    const c = core([{ type: "bonus", subType: "initiative", value: 1 }]);
    expect(activeBucketMods(c)).toBe(activeBucketMods(c));
  });

  it("keeps each core's own result", () => {
    const a = core([{ type: "bonus", subType: "initiative", value: 1 }]);
    const b = core([{ type: "bonus", subType: "initiative", value: 2 }]);
    expect(activeBucketMods(a).map(({ mod }) => mod.value)).toEqual([1]);
    expect(activeBucketMods(b).map(({ mod }) => mod.value)).toEqual([2]);
  });
});
