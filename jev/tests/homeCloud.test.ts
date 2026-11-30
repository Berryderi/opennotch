import { describe, expect, it } from "vitest";
import { CLOUD_LEAVES_TEXT, CLOUD_PAGE_PARSERS, cloudView, parseCloudState, type CloudState } from "../src/home/cloudProtocol";

const base: CloudState = { brain: "local", hasKey: false, canStore: true, model: "claude-haiku-5-5", spentUsd: 0, dailyUsd: 1, notice: null };

describe("home window: cloud brain messages", () => {
  it("takes exactly the payloads it expects", () => {
    expect(CLOUD_PAGE_PARSERS["home:cloud-set"]({ enabled: true })).toEqual({ enabled: true });
    expect(CLOUD_PAGE_PARSERS["home:cloud-set"]({ enabled: "yes" })).toBeNull();
    expect(CLOUD_PAGE_PARSERS["home:cloud-set"]({ enabled: true, extra: 1 })).toBeNull();
    expect(CLOUD_PAGE_PARSERS["home:cloud-key-save"]({ key: "sk-ant-x" })).toEqual({ key: "sk-ant-x" });
    expect(CLOUD_PAGE_PARSERS["home:cloud-key-save"]({ key: 5 })).toBeNull();
    expect(CLOUD_PAGE_PARSERS["home:cloud-key-save"]({ key: "x".repeat(1001) })).toBeNull();
    expect(CLOUD_PAGE_PARSERS["home:cloud-key-save"]({ key: "k", more: "k" })).toBeNull();
    expect(CLOUD_PAGE_PARSERS["home:cloud-key-remove"]({})).toEqual({});
    expect(CLOUD_PAGE_PARSERS["home:cloud-key-remove"]({ key: "k" })).toBeNull();
  });

  it("rebuilds the state field by field, and it has no field that could carry a key", () => {
    expect(parseCloudState(base)).toEqual(base);
    expect(parseCloudState({ ...base, key: "sk-ant-secret" })).toEqual(base);
    expect(parseCloudState({ ...base, brain: "cloud" })).toBeNull();
    expect(parseCloudState({ ...base, spentUsd: -1 })).toBeNull();
    expect(parseCloudState({ ...base, notice: "hello" })).toBeNull();
    expect(Object.keys(base).sort()).toEqual(["brain", "canStore", "dailyUsd", "hasKey", "model", "notice", "spentUsd"]);
  });

  it("says what leaves the PC, in plain words", () => {
    expect(CLOUD_LEAVES_TEXT).toContain("what you said");
    expect(CLOUD_LEAVES_TEXT).toContain("titles of your open windows");
    expect(CLOUD_LEAVES_TEXT).toContain("reads on screen or in files");
    expect(CLOUD_LEAVES_TEXT).toContain("Anthropic");
    expect(CLOUD_LEAVES_TEXT).toContain("a picture of the screen or the active window when the agent looks at it");
  });

  it("never shows the key: only whether one is saved", () => {
    expect(cloudView(base).status).toBe("No key saved.");
    expect(cloudView({ ...base, hasKey: true }).status).toBe("A key is saved.");
    expect(cloudView({ ...base, hasKey: true, notice: "saved" }).status).toBe("Key saved. A key is saved.");
  });

  it("lets Claude be turned on only once a key is saved, and says which AI answers", () => {
    expect(cloudView(base)).toMatchObject({ switchOn: false, switchEnabled: false, removeEnabled: false, active: false });
    expect(cloudView({ ...base, hasKey: true })).toMatchObject({ switchOn: false, switchEnabled: true, removeEnabled: true, active: false });
    const on = cloudView({ ...base, hasKey: true, brain: "claude" });
    expect(on).toMatchObject({ switchOn: true, switchEnabled: true, active: true });
    expect(on.switchNote).toBe("On: Claude (claude-haiku-5-5) picks the agent's steps.");
    expect(cloudView({ ...base, brain: "claude" }).switchNote).toBe("Save a key first: until then the local AI answers.");
  });

  it("shows today's spend against the limit", () => {
    expect(cloudView({ ...base, spentUsd: 0.0312, dailyUsd: 1 }).spend).toBe("Used today: $0.03 of $1.00. Past the limit, the local AI answers for the rest of the day (voiceAgentCloudDailyUsd in the settings file).");
    expect(cloudView({ ...base, spentUsd: Number.MAX_VALUE }).spend).toMatch(/^Used today: the limit/);
  });

  it("explains a refused key, and a PC that can't store one safely", () => {
    expect(cloudView({ ...base, notice: "invalid" }).status).toBe("That doesn't look like a Claude API key (it starts with sk-ant-). No key saved.");
    expect(cloudView({ ...base, canStore: false }).status).toMatch(/can't store a key safely/);
    expect(cloudView({ ...base, canStore: false }).saveEnabled).toBe(false);
  });
});
