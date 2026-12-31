const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov"];

/** True when an attachment should play in a <video> element (by content type or filename). */
export function isVideoAttachment(attachment: {
  contentType?: string | null;
  originalFilename?: string | null;
}): boolean {
  if (attachment.contentType?.toLowerCase().startsWith("video/")) return true;
  const name = attachment.originalFilename?.toLowerCase() ?? "";
  return VIDEO_EXTENSIONS.some((ext) => name.endsWith(ext));
}
