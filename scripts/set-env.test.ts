import { describe, expect, it } from "vitest";
import { upsertEnv } from "./set-env";

describe("upsertEnv", () => {
  it("replaces existing keys in place and appends new ones", () => {
    const out = upsertEnv('A="1"\nGEMINI_MODEL="old"\nB=2\n', { GEMINI_MODEL: "gemma-4-31b-it", NEW_KEY: "x" });
    expect(out).toBe('A="1"\nGEMINI_MODEL="gemma-4-31b-it"\nB=2\nNEW_KEY="x"\n');
  });
  it("keeps numbers unquoted and rejects newlines and bad keys", () => {
    expect(upsertEnv("", { GEMINI_RPM: "25" })).toBe("GEMINI_RPM=25\n");
    expect(() => upsertEnv("", { A: "x\ny" })).toThrow();
    expect(() => upsertEnv("", { "bad key": "x" })).toThrow();
  });
});
