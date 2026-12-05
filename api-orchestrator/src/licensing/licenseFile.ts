export const MAX_LICENSE_FILE_BYTES = 24_000;

export function readLicenseFile(content: unknown): string {
  if (typeof content !== "string" || !content.trim() || Buffer.byteLength(content) > MAX_LICENSE_FILE_BYTES) {
    throw new Error("Choose a signed license file under 24 KB.");
  }
  let envelope: { format?: unknown; token?: unknown };
  try { envelope = JSON.parse(content); }
  catch { throw new Error("The file is not valid JSON."); }
  if (!envelope || envelope.format !== "aplomb-license/v1" || typeof envelope.token !== "string" || !envelope.token.trim()) {
    throw new Error("The file must be an Aplomb signed license.");
  }
  return envelope.token.trim();
}
