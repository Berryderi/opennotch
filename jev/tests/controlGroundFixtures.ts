// Loader for the three recorded-style element lists in tests/fixtures/control-elements-*.json, shared by the
// grounding tests and the live-model grounding eval. Not a test file itself.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { UiElement } from "../src/core/control/helper";

export interface FixtureCase {
  say: string;
  /** What `matchByName` must return (without the `by` field). */
  name: { kind: "one"; index: number } | { kind: "many"; indexes: number[] } | { kind: "none" };
  /** The element the AI should pick (-1: none; -2: not an AI case, name matching settles it). */
  ai: number;
}

export interface Fixture {
  app: string;
  elements: UiElement[];
  cases: FixtureCase[];
}

export const FIXTURE_NAMES = ["browser", "settings", "explorer"] as const;
export type FixtureName = (typeof FIXTURE_NAMES)[number];

export function loadFixture(name: FixtureName): Fixture {
  const file = path.join(__dirname, "fixtures", `control-elements-${name}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as Fixture;
}
