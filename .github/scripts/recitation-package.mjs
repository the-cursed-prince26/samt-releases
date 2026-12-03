const hash = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export function validRecitationPackage(p) {
  if (
    !p ||
    typeof p.id !== "string" ||
    typeof p.version !== "string" ||
    p.version.length > 40 ||
    !p.files ||
    Object.keys(p.files).sort().join(",") !==
      "model,tokens,wordModel,wordTokens" ||
    p.schema !== 1 ||
    p.engineContract !== 1 ||
    !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(p.id) ||
    !/^\d+\.\d+\.\d+$/.test(p.version) ||
    !hash(p.references?.phonemes) ||
    !hash(p.references?.wordReferences)
  )
    return false;
  let bytes = 0;
  for (const role of ["model", "tokens", "wordModel", "wordTokens"]) {
    const f = p.files?.[role];
    if (
      !f ||
      !hash(f.sha256) ||
      !Number.isInteger(f.bytes) ||
      f.bytes < 1 ||
      f.bytes > 536870912 ||
      !Array.isArray(f.parts) ||
      !f.parts.length ||
      f.parts.length > 16
    )
      return false;
    bytes += f.bytes;
    let decoded = 0;
    for (const part of f.parts) {
      if (
        !hash(part.sha256) ||
        !hash(part.decodedSha256) ||
        !Number.isInteger(part.bytes) ||
        part.bytes < 1 ||
        part.bytes > 67108864 ||
        !Number.isInteger(part.decodedBytes) ||
        part.decodedBytes < 1 ||
        part.decodedBytes > 67108864 ||
        !["identity", "gzip"].includes(part.encoding)
      )
        return false;
      if (
        part.encoding === "identity" &&
        (part.bytes !== part.decodedBytes || part.sha256 !== part.decodedSha256)
      )
        return false;
      try {
        const u = new URL(part.url);
        if (
          u.protocol !== "https:" ||
          u.host !== "github.com" ||
          u.username ||
          u.password ||
          u.search ||
          u.hash ||
          u.pathname.split("/")[5] !== `recitation-models-${p.version}` ||
          !/^\/the-cursed-prince26\/samt-releases\/releases\/download\/recitation-models-[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(
            u.pathname,
          )
        )
          return false;
      } catch {
        return false;
      }
      decoded += part.decodedBytes;
    }
    if (decoded !== f.bytes) return false;
  }
  return bytes <= 805306368;
}
export const packageDownloadBytes = (p) =>
  Object.values(p.files).reduce(
    (n, f) => n + f.parts.reduce((s, part) => s + part.bytes, 0),
    0,
  );

// Shared by the browser and trusted runner; no credentials or platform runtime.
export function validateRecitationPreview(preview) {
  const fail = () => {
    throw new Error("INVALID_RECITATION_UPLOAD");
  };
  const p = preview?.package;
  if (
    preview?.kind !== "recitation" ||
    !validRecitationPackage(p) ||
    preview.tag !== `recitation-models-${p.version}` ||
    !/^[a-f0-9]{64}$/.test(preview.preview_id || "") ||
    !Array.isArray(preview.packages) ||
    preview.packages.length > 67
  )
    fail();
  const expected = new Map();
  for (const file of Object.values(p.files)) {
    for (const part of file.parts) {
      const name = new URL(part.url).pathname.split("/").at(-1);
      if (
        ["package.json", "licenses.zip", "README.md", "update.json"].includes(
          name,
        )
      )
        fail();
      const old = expected.get(name);
      if (old && (old.size !== part.bytes || old.sha256 !== part.sha256))
        fail();
      expected.set(name, { size: part.bytes, sha256: part.sha256 });
    }
  }
  const names = new Set();
  let total = 0;
  for (const f of preview.packages) {
    if (
      !f ||
      typeof f.filename !== "string" ||
      names.has(f.filename) ||
      !Number.isSafeInteger(f.size) ||
      f.size < 1 ||
      !hash(f.sha256)
    )
      fail();
    names.add(f.filename);
    total += f.size;
    const want = expected.get(f.filename);
    if (want) {
      if (f.size !== want.size || f.sha256 !== want.sha256) fail();
    } else if (
      !["package.json", "licenses.zip", "README.md"].includes(f.filename) ||
      f.size > 1048576
    )
      fail();
  }
  if (
    total > 806354944 ||
    !names.has("package.json") ||
    !names.has("licenses.zip") ||
    [...expected.keys()].some((n) => !names.has(n))
  )
    fail();
  return preview;
}
