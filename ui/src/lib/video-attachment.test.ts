import { describe, expect, it } from "vitest";
import { isVideoAttachment } from "./video-attachment";

describe("isVideoAttachment", () => {
  it("detects by content type", () => {
    expect(isVideoAttachment({ contentType: "video/mp4", originalFilename: "a" })).toBe(true);
    expect(isVideoAttachment({ contentType: "video/webm", originalFilename: null })).toBe(true);
  });
  it("detects by filename when the content type is generic", () => {
    expect(isVideoAttachment({ contentType: "application/octet-stream", originalFilename: "Demo.MP4" })).toBe(true);
    expect(isVideoAttachment({ contentType: "application/octet-stream", originalFilename: "d.webm" })).toBe(true);
    expect(isVideoAttachment({ contentType: "application/octet-stream", originalFilename: "d.mov" })).toBe(true);
  });
  it("leaves other attachments alone", () => {
    for (const [contentType, originalFilename] of [
      ["image/png", "a.png"],
      ["text/markdown", "a.md"],
      ["text/html", "a.html"],
      ["application/json", "a.json"],
      ["text/plain", "mp4.txt"],
    ]) {
      expect(isVideoAttachment({ contentType, originalFilename })).toBe(false);
    }
  });
});
