/**
 * Carry-over (cd): a weapon the player customized on D&D Beyond. Its
 * `characterValues` (valueTypeId 1439493548, valueId = the inventory entry id)
 * carry D&D Beyond's AdjustmentTypeEnum: 10 FIXED_VALUE_BONUS (damage),
 * 12 TO_HIT_BONUS, 13 TO_HIT_OVERRIDE. The site's weapon row (character app,
 * 2026-12-03) adds 12 to the to-hit, lets 13 replace it, and adds 10 to the
 * damage and the versatile damage. Its own magic bonus counts only when the
 * copy is attuned, if the modifier requires attunement and the item can be
 * attuned (live: Xarius 58640338's unattuned "Sun Blade (Rage Bonus)").
 */
import { describe, expect, it } from "vitest";
import { block, combat } from "./fixtures/combat-helpers.js";

const ENTRY = 1439493548;
const magic = (extra: Record<string, unknown> = {}) => ({ type: "bonus", subType: "magic", value: 2, ...extra });
const sword = (id: number, extra: Record<string, unknown> = {}, defExtra: Record<string, unknown> = {}) => ({
  id, equipped: true, quantity: 1,
  definition: {
    id: 7000, name: "Longsword", type: "Longsword", filterType: "Weapon", categoryId: 2, attackType: 1,
    damage: { diceString: "1d8" }, damageType: "Slashing",
    properties: [{ name: "Versatile", notes: "1d10" }], grantedModifiers: [], ...defExtra,
  },
  ...extra,
});
const value = (valueId: unknown, typeId: number, v: unknown, valueTypeId: unknown = ENTRY) => ({ typeId, value: v, valueId, valueTypeId });
const rows = (out: string) => block(out, "ACTIONS").split("\n").filter(l => l.startsWith("•") && !l.startsWith("• Unarmed"));
const hit = (l: string) => Number(/([+-]\d+) to hit/.exec(l)?.[1]);
const dmg = (l: string) => Number(/1d8([+-]\d+)/.exec(l)?.[1] ?? 0);
const versatile = (l: string) => Number(/1d10([+-]\d+) two-handed/.exec(l)?.[1] ?? 0);

const plain = rows(combat({ inventory: [sword(1)] }))[0];

describe("custom weapon values (carry-over (cd))", () => {
  it("TO_HIT_BONUS (12) adds to the to-hit only", () => {
    const row = rows(combat({ inventory: [sword(1)], characterValues: [value(1, 12, 2)] }))[0];
    expect(hit(row)).toBe(hit(plain) + 2);
    expect(dmg(row)).toBe(dmg(plain));
  });

  it("FIXED_VALUE_BONUS (10) adds to the damage and the versatile damage, not the to-hit", () => {
    const row = rows(combat({ inventory: [sword(1)], characterValues: [value(1, 10, 3)] }))[0];
    expect(hit(row)).toBe(hit(plain));
    expect(dmg(row)).toBe(dmg(plain) + 3);
    expect(versatile(row)).toBe(versatile(plain) + 3);
  });

  it("TO_HIT_OVERRIDE (13) replaces the to-hit, the bonus included", () => {
    const row = rows(combat({ inventory: [sword(1)], characterValues: [value(1, 12, 2), value(1, 13, 11)] }))[0];
    expect(hit(row)).toBe(11);
    expect(dmg(row)).toBe(dmg(plain));
  });

  it("a value numbered as a string counts; another entity's value, a non-integer and a null entry don't", () => {
    const row = (characterValues: unknown[]) => rows(combat({ inventory: [sword(1)], characterValues }))[0];
    expect(hit(row([value("1", 12, "2")]))).toBe(hit(plain) + 2);
    expect(hit(row([value(1, 12, 2, 12168134)]))).toBe(hit(plain));
    expect(hit(row([value(1, 12, 1.5), value(1, 12, "x"), null]))).toBe(hit(plain));
  });

  it("a to-hit override of 0 prints +0", () => {
    const row = rows(combat({ inventory: [sword(1)], characterValues: [value(1, 13, 0)] }))[0];
    expect(row).toContain("+0 to hit");
  });

  it("a later entry for the same item and type wins, as on the site (its lookup is keyed, last write wins)", () => {
    const row = rows(combat({ inventory: [sword(1)], characterValues: [value(1, 12, 2), value(1, 12, 5)] }))[0];
    expect(hit(row)).toBe(hit(plain) + 5);
  });

  it("an entry with a context (contextId or contextTypeId set) is not the item's own value, so it is ignored", () => {
    const row = (extra: Record<string, unknown>) =>
      rows(combat({ inventory: [sword(1)], characterValues: [{ ...value(1, 12, 2), ...extra }] }))[0];
    expect(hit(row({ contextId: 5, contextTypeId: 12168134 }))).toBe(hit(plain));
    expect(hit(row({ contextId: null, contextTypeId: null }))).toBe(hit(plain) + 2);
  });

  it("applies to its own copy only, and a customized copy is never merged with a plain one", () => {
    const out = rows(combat({ inventory: [sword(1), sword(2)], characterValues: [value(2, 10, 2)] }));
    expect(out).toHaveLength(2);
    expect(out.map(dmg).sort()).toEqual([dmg(plain), dmg(plain) + 2].sort());
    expect(out.join("\n")).not.toContain("×2");
  });
});

describe("a weapon's own magic bonus follows its copy's attunement", () => {
  const attunable = { canAttune: true, grantedModifiers: [magic({ requiresAttunement: true })] };

  it("an unattuned copy of a weapon that requires attunement gets no magic bonus", () => {
    const row = rows(combat({ inventory: [sword(1, { isAttuned: false }, attunable)] }))[0];
    expect(hit(row)).toBe(hit(plain));
    expect(dmg(row)).toBe(dmg(plain));
  });

  it("reads the flags by truthiness, as the site does (a 1 counts as true)", () => {
    const row = rows(combat({ inventory: [sword(1, { isAttuned: 0 }, { canAttune: 1, grantedModifiers: [magic({ requiresAttunement: 1 })] })] }))[0];
    expect(hit(row)).toBe(hit(plain));
  });

  it("an attuned copy keeps it", () => {
    const row = rows(combat({ inventory: [sword(1, { isAttuned: true }, attunable)] }))[0];
    expect(hit(row)).toBe(hit(plain) + 2);
    expect(dmg(row)).toBe(dmg(plain) + 2);
  });

  it("a magic modifier that doesn't require attunement always counts", () => {
    const row = rows(combat({ inventory: [sword(1, { isAttuned: false }, { canAttune: true, grantedModifiers: [magic()] })] }))[0];
    expect(hit(row)).toBe(hit(plain) + 2);
  });

  it("the live shape: an attuned Sun Blade and an unattuned customized copy (Xarius 58640338)", () => {
    const out = rows(combat({
      inventory: [sword(1, { isAttuned: true }, attunable), sword(2, { isAttuned: false }, attunable)],
      characterValues: [value(2, 10, 4), value(2, 12, 2)],
    }));
    expect(out).toHaveLength(2);
    // The site: the same to-hit, and the copy's damage 2 higher.
    expect(hit(out[1])).toBe(hit(out[0]));
    expect(dmg(out[1])).toBe(dmg(out[0]) + 2);
  });
});
