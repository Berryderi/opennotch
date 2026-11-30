import test from "node:test";
import assert from "node:assert/strict";
import { MAX_SCREENS, clampScreen, cleanScreens, screenIndex, swipeTo } from "../src/lib/desk/screens.ts";

const two = [{ label: "1", width: 2560, height: 1440 }, { label: "2", width: 1920, height: 1080 }];

test("screens: a good list comes back trimmed and as is", () => {
  assert.deepEqual(cleanScreens({ screens: [{ label: " 1 ", width: 2560, height: 1440 }, two[1]] }), two);
});

test("screens: junk is refused (null), never partly stored", () => {
  for (const body of [null, {}, { screens: [] }, { screens: "x" }, { screens: [{ label: "", width: 1, height: 1 }] },
    { screens: [{ label: "1", width: 0, height: 10 }] }, { screens: [{ label: "1", width: 1.5, height: 10 }] },
    { screens: [{ label: "1", width: 99_999, height: 10 }] }, { screens: [two[0], { label: "2" }] },
    { screens: Array.from({ length: MAX_SCREENS + 1 }, () => two[0]) }]) {
    assert.equal(cleanScreens(body), null, JSON.stringify(body).slice(0, 80));
  }
});

test("screens: a long label is cut, not refused", () => {
  assert.equal(cleanScreens({ screens: [{ label: "x".repeat(100), width: 10, height: 10 }] })[0].label.length, 40);
});

test("screen index: only an integer inside the list", () => {
  assert.equal(screenIndex({ index: 1 }, 2), 1);
  for (const body of [{ index: 2 }, { index: -1 }, { index: 0.5 }, { index: "1" }, {}, null]) assert.equal(screenIndex(body, 2), null);
});

test("clamp: a chosen screen that no longer exists becomes the last one", () => {
  assert.equal(clampScreen(2, 2), 1);
  assert.equal(clampScreen(1, 3), 1);
  assert.equal(clampScreen(-3, 3), 0);
  assert.equal(clampScreen(5, 0), 0);
});

test("swipe: finger left shows the next screen to the right; no wrap; small or vertical moves don't count", () => {
  assert.equal(swipeTo(0, 3, -120, 10), 1);
  assert.equal(swipeTo(1, 3, 120, 0), 0);
  assert.equal(swipeTo(2, 3, -120, 0), 2); // already the rightmost
  assert.equal(swipeTo(0, 3, 120, 0), 0); // already the leftmost
  assert.equal(swipeTo(0, 3, -30, 0), 0); // too short
  assert.equal(swipeTo(0, 3, -80, 90), 0); // mostly vertical: a scroll
});
