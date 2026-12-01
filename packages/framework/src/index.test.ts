import { describe, expect, it } from "vitest";
import { VERSION } from "./index.ts";

describe("framework", () => {
  it("expose sa version", () => {
    expect(VERSION).toBe("0.0.0");
  });
});
