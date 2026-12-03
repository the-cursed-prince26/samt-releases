import { createHash } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { validateRecitationPreview } from "./recitation-package.mjs";

const assert = (ok, message) => {
  if (!ok) throw new Error(message);
};
const sha = (v) => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
export async function assembleRecitation({
  client,
  session,
  draft,
  tree,
  commit,
  ref,
  id,
  directory,
}) {
  assert(
    draft.draft && !draft.published_at && draft.prerelease === true,
    "Recitation release must remain a prerelease draft",
  );
  const match = draft.body?.match(
    /<!-- samt-recitation:v1\r?\n([\s\S]*?)\r?\n-->/,
  );
  assert(match, "Missing recitation upload authorization");
  const envelope = JSON.parse(match[1]),
    preview = validateRecitationPreview(envelope.preview);
  assert(
    envelope.release_id === id &&
      envelope.upload?.sha === commit &&
      envelope.upload?.ref === ref &&
      (draft.tag_name === preview.tag ||
        /^untagged-[a-f0-9]+$/.test(draft.tag_name)) &&
      session.version === 1 &&
      session.release_id === id &&
      session.preview_id === preview.preview_id &&
      Array.isArray(session.packages) &&
      session.packages.length === preview.packages.length,
    "Recitation session differs from approved preview",
  );
  const paths = new Map(tree.tree.map((v) => [v.path, v]));
  const files = [];
  for (let index = 0; index < session.packages.length; index++) {
    const pkg = session.packages[index],
      expected = preview.packages[index];
    assert(
      pkg.filename === expected.filename &&
        pkg.size === expected.size &&
        pkg.sha256 === expected.sha256,
      "Recitation package differs",
    );
    const sizes = pkg.chunk_sizes;
    assert(
      Array.isArray(pkg.chunks) &&
        Array.isArray(sizes) &&
        sizes.length === pkg.chunks.length &&
        sizes.length <= Math.ceil(pkg.size / (4 * 1024 ** 2)) &&
        sizes.every(
          (v) => Number.isSafeInteger(v) && v > 0 && v <= 16 * 1024 ** 2,
        ) &&
        sizes.reduce((n, v) => n + v, 0) === pkg.size,
      "Invalid recitation chunk sizes",
    );
    const file = join(directory, String(index)),
      handle = await open(file, "wx"),
      hash = createHash("sha256");
    let length = 0;
    try {
      for (let part = 0; part < pkg.chunks.length; part++) {
        const chunkSha = pkg.chunks[part],
          entry = paths.get(`chunks/${index}/${part}`);
        assert(
          sha(chunkSha) &&
            entry?.type === "blob" &&
            entry.sha === chunkSha &&
            entry.size === sizes[part],
          "Invalid recitation chunk tree",
        );
        const bytes = await client.request(
          "GET",
          `/git/blobs/${chunkSha}`,
          undefined,
          { raw: true },
        );
        assert(
          bytes.length === sizes[part] &&
            createHash("sha1")
              .update(`blob ${bytes.length}\0`)
              .update(bytes)
              .digest("hex") === chunkSha,
          "Invalid recitation chunk bytes",
        );
        hash.update(bytes);
        length += bytes.length;
        await handle.writeFile(bytes);
      }
    } finally {
      await handle.close();
    }
    assert(
      length === pkg.size && hash.digest("hex") === pkg.sha256,
      "Recitation SHA-256 mismatch",
    );
    files.push({ ...expected, file });
  }
  const definition = files.find((f) => f.filename === "package.json");
  assert(
    isDeepStrictEqual(
      JSON.parse(await readFile(definition.file, "utf8")),
      preview.package,
    ),
    "Uploaded package.json differs from approved models",
  );
  const current = await client.request("GET", `/releases/${id}`);
  assert(
    String(current.id) === id &&
      current.draft &&
      !current.published_at &&
      current.prerelease === true &&
      current.body === draft.body &&
      current.tag_name === draft.tag_name,
    "Recitation draft changed during assembly",
  );
  const assets = await client.request(
    "GET",
    `/releases/${id}/assets?per_page=100`,
  );
  for (const f of files) {
    const matches = assets.filter((a) => a.name === f.filename);
    if (matches.length) {
      assert(
        matches.length === 1 &&
          matches[0].state === "uploaded" &&
          matches[0].size === f.size &&
          matches[0].digest === `sha256:${f.sha256}`,
        "Existing recitation asset differs; refusing overwrite",
      );
      continue;
    }
    const asset = await client.request(
      "POST",
      `/releases/${id}/assets?name=${encodeURIComponent(f.filename)}`,
      undefined,
      { file: f.file },
    );
    assert(
      asset.state === "uploaded" &&
        asset.name === f.filename &&
        asset.size === f.size &&
        asset.digest === `sha256:${f.sha256}`,
      "Recitation asset upload verification failed",
    );
  }
}
