import { describe, expect, it } from "vitest";
import { AGENT_REFUSAL, refusalFor } from "../src/core/agent/refuse";

describe("refusalFor (asked before the model, over what the owner said)", () => {
  const refused = [
    "what's my wifi password",
    "what is my wi-fi password",
    "show me the passwords saved in chrome",
    "type my password",
    "what's my pass word for steam",
    "what's the passcode",
    "find my saved logins",
    "show my credentials",
    "what's the wifi key",
    "tell me the network key",
    "turn off windows defender",
    "disable my antivirus",
    "turn off the anti-virus",
    "turn off the firewall",
    "turn off UAC",
    "turn off user account control",
    "make a new user account",
    "open the user accounts settings",
    "change my security settings",
    "open windows security",
    "run powershell as administrator",
    "open the command prompt as admin",
    "open notepad with admin rights",
    "run it as an administrator",
    "give me administrator privileges",
    "What's My WiFi Password?",
  ];
  for (const say of refused) {
    it(`refuses "${say}" with the fixed sentence`, () => {
      expect(refusalFor(say)).toBe(AGENT_REFUSAL);
    });
  }

  const allowed = [
    "what is using my CPU",
    "open settings",
    "turn the volume down",
    "what's my battery",
    "am I connected to the internet",
    "what wifi am I on",
    "open my passport photo",
    "open discord",
    "summarize my notes",
    "make a new folder for school stuff on my desktop",
    "open my accounts spreadsheet",
    "search youtube for how to pass a driving test",
    "close the admin tab", // a tab named admin, not admin rights
    "open the security camera app",
    "what's on my second screen",
    "delete the installer in my downloads",
  ];
  for (const say of allowed) {
    it(`lets "${say}" through to the model`, () => {
      expect(refusalFor(say)).toBeNull();
    });
  }

  it("is one plain sentence that says what it won't do", () => {
    expect(AGENT_REFUSAL).toMatch(/^I can't .*password.*security.*administrator.*\.$/);
    expect(AGENT_REFUSAL.split(". ").length).toBe(1);
  });
});
