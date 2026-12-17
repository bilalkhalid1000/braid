import { describe, expect, it } from "vitest";

import { refChips } from "./refChips";

const origin = [{ name: "origin" }];
const labels = (refs: string[], remotes = origin) =>
  refChips(refs, remotes).map((chip) => [chip.label, chip.className]);

describe("refChips", () => {
  it("shortens a remote branch to the remote beside the local one it matches", () => {
    expect(labels(["HEAD -> feature/login", "origin/feature/login"])).toEqual([
      ["feature/login", "ref-head"],
      ["origin", "ref-remote"],
    ]);
  });

  it("keeps a remote branch whole when nothing local is here to name it", () => {
    expect(labels(["main", "origin/login"])).toEqual([
      ["main", "ref-local"],
      ["origin/login", "ref-remote"],
    ]);
  });

  it("does not take a slash in a local branch for a remote", () => {
    expect(labels(["feature/login"])).toEqual([["feature/login", "ref-local"]]);
  });

  it("leaves out the remote's HEAD and writes a tag by its name", () => {
    expect(labels(["tag: v1.0.0", "origin/HEAD"])).toEqual([["v1.0.0", "ref-tag"]]);
  });
});
