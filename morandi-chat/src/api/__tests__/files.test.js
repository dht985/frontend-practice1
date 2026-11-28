import { afterEach, describe, expect, it, vi } from "vitest";
import { kindOf, prepareAttachments } from "../files";

const config = {
  provider: "kimi",
  baseURL: "https://api.moonshot.cn/v1",
  apiKey: "test-key",
  model: "kimi-k3",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("attachment processing", () => {
  it("classifies supported attachment kinds", () => {
    expect(kindOf(new File(["x"], "photo.png", { type: "image/png" }))).toBe("image");
    expect(kindOf(new File(["x"], "clip.mp4", { type: "video/mp4" }))).toBe("video");
    expect(kindOf(new File(["x"], "notes.pdf", { type: "application/pdf" }))).toBe("doc");
  });

  it("injects text files locally without calling fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const file = new File(["本地附件内容"], "notes.txt", { type: "text/plain" });

    const result = await prepareAttachments([file], config, vi.fn());

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.systemMessages[0].content).toContain("本地附件内容");
    expect(result.skipped).toEqual([]);
  });

  it("asks users to convert legacy Office files instead of attempting a failing upload", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const file = new File(["legacy"], "old.doc", { type: "application/msword" });

    const result = await prepareAttachments([file], config, vi.fn());

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.skipped[0].reason).toContain("另存为 DOCX");
  });
});
