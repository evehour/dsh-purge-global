import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { importArchive, importFromPath, listSkills, readSkill, saveSkill } from "../lib/skills.js";

// Produce ordinary archives with an independent standard-library writer on all three CI platforms.
const fixtures = `
import io, os, sys, tarfile, zipfile
root = sys.argv[1]
doc = b"---\\nname: sample-art\\ndescription: Test fixture\\n---\\n\\nExample\\n"
for fmt, label in [(tarfile.USTAR_FORMAT, "ustar"), (tarfile.PAX_FORMAT, "pax"), (tarfile.GNU_FORMAT, "gnu")]:
    with tarfile.open(os.path.join(root, label + ".tgz"), "w:gz", format=fmt) as bundle:
        for name, data in [("pkg/SKILL.md", doc), ("pkg/" + "a" * 90 + "/" + "b" * 35, b"sample")]:
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            bundle.addfile(entry, io.BytesIO(data))
with tarfile.open(os.path.join(root, "link.tar"), "w") as bundle:
    entry = tarfile.TarInfo("pkg/alias")
    entry.type = tarfile.SYMTYPE
    entry.linkname = "SKILL.md"
    bundle.addfile(entry)
for kind in ("normal", "link", "many"):
    with zipfile.ZipFile(os.path.join(root, kind + ".zip"), "w", zipfile.ZIP_DEFLATED) as bundle:
        bundle.writestr("pkg/SKILL.md", doc)
        if kind == "link":
            entry = zipfile.ZipInfo("pkg/alias")
            entry.create_system = 3
            entry.external_attr = 0o120777 << 16
            bundle.writestr(entry, "SKILL.md")
        if kind == "many":
            for n in range(205):
                bundle.writestr("pkg/file" + str(n), b"x")
`;

test("skill imports preserve long paths, reject links and enforce the entry limit before installation", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-archive-import-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync(process.platform === "win32" ? "python" : "python3", ["-c", fixtures, root]);
  for (const name of ["ustar.tgz", "pax.tgz", "gnu.tgz", "normal.zip"]) {
    const home = path.join(root, "home-" + name);
    await importArchive(home, fs.readFileSync(path.join(root, name)), name);
    const result = await readSkill(home, "sample-art");
    assert.equal(result.id, "sample-art");
    if (name.endsWith(".tgz")) {
      const extra = path.join(path.dirname(result.path), "a".repeat(90), "b".repeat(35));
      assert.equal(fs.readFileSync(extra, "utf8"), "sample");
    }
  }
  for (const name of ["link.tar", "link.zip", "many.zip"]) {
    const home = path.join(root, "rejected-" + name);
    await assert.rejects(importArchive(home, fs.readFileSync(path.join(root, name)), name), /일반 파일과 디렉터리만|링크 항목|항목이 너무 많/);
    assert.equal(fs.existsSync(home), false);
  }
});

const skillDoc = (id, desc, body) => `---\nname: ${id}\ndescription: ${desc}\n---\n\n${body}\n`;
const putFile = (fp, text) => { fs.mkdirSync(path.dirname(fp), { recursive: true }); fs.writeFileSync(fp, text, "utf8"); };

test("#679 saveSkill preserves companion files in place and rejects symlink/collision/duplicate hazards", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-save-guard-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const skillsRoot = path.join(root, "skills");
  const outside = path.join(root, "outside");
  fs.mkdirSync(skillsRoot, { recursive: true });

  // Companion files survive in-place saveSkill edits.
  const bundleDir = path.join(skillsRoot, "my-skill");
  putFile(path.join(bundleDir, "SKILL.md"), skillDoc("my-skill", "v1", "old body"));
  putFile(path.join(bundleDir, "scripts", "helper.sh"), "echo ok\n");
  putFile(path.join(bundleDir, "notes.txt"), "keep me");
  const updated = await saveSkill(root, "my-skill", skillDoc("my-skill", "v2", "new body"), "v2");
  assert.match(updated.content, /new body/);
  assert.equal(fs.readFileSync(path.join(bundleDir, "scripts", "helper.sh"), "utf8"), "echo ok\n");
  assert.equal(fs.readFileSync(path.join(bundleDir, "notes.txt"), "utf8"), "keep me");
  await assert.rejects(saveSkill(root, "my-skill", "", "dup", { createOnly: true }), /이미 존재/);

  // Symlinked directory and file collision fail closed without touching target.
  const extSkill = path.join(outside, "SKILL.md");
  putFile(extSkill, skillDoc("link-dir", "ext", "untouched"));
  const linkedDir = path.join(skillsRoot, "link-dir");
  fs.symlinkSync(outside, linkedDir, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(saveSkill(root, "link-dir", skillDoc("link-dir", "x", "pwned"), "x"), /symlink|escaped/i);
  assert.equal(fs.lstatSync(linkedDir).isSymbolicLink(), true);
  assert.match(fs.readFileSync(extSkill, "utf8"), /untouched/);

  const collision = path.join(skillsRoot, "file-collision");
  putFile(collision, "not a dir");
  await assert.rejects(saveSkill(root, "file-collision", skillDoc("file-collision", "x", "body"), "x"), /skill directory path is not a directory/);
  assert.equal(fs.readFileSync(collision, "utf8"), "not a dir");

  // Duplicate declared skill name is flagged and blocked.
  const declared = path.join(skillsRoot, "first", "SKILL.md");
  const taken = path.join(skillsRoot, "second", "SKILL.md");
  putFile(declared, skillDoc("second", "original", "first body"));
  putFile(taken, skillDoc("third", "different", "second body"));
  assert.equal((await readSkill(root, "second")).path, declared);
  await assert.rejects(saveSkill(root, "second", "edit"), /already exists/);
  assert.match(fs.readFileSync(taken, "utf8"), /second body/);
  putFile(path.join(skillsRoot, "duplicate.md"), skillDoc("second", "duplicate", "do not pick"));
  await assert.rejects(saveSkill(root, "second", "edit"), /중복/);
  assert.equal((await listSkills(root)).find(s => s.id === "second").valid, false);

  // Failed publish rename rolls back intact without losing companion files.
  const rename = fs.renameSync;
  const source = path.join(root, "import-source");
  putFile(path.join(source, "SKILL.md"), skillDoc("original", "import", "new"));
  try {
    fs.renameSync = (from, to) => {
      if (from.endsWith(".tmp") || path.basename(from) === "incoming") throw new Error("publish failed");
      return rename(from, to);
    };
    const fp = path.join(skillsRoot, "original", "SKILL.md");
    const before = skillDoc("original", "old", "saved");
    putFile(fp, before);
    putFile(path.join(path.dirname(fp), ".git", "keep"), "intact");
    await assert.rejects(importFromPath(root, source), /publish failed/);
    assert.equal(fs.readFileSync(path.join(path.dirname(fp), ".git", "keep"), "utf8"), "intact");
    await assert.rejects(saveSkill(root, "original", "new"), /publish failed/);
    assert.equal(fs.readFileSync(fp, "utf8"), before);
  } finally { fs.renameSync = rename; }
});
