import { describe, expect, it } from "vitest";

import { checksOf, ghSetup, parsePulls } from "./pulls";

describe("checksOf", () => {
  it("reads GitHub's combined state", () => {
    expect(checksOf("SUCCESS")).toBe("passing");
    expect(checksOf("FAILURE")).toBe("failing");
    expect(checksOf("ERROR")).toBe("failing");
    expect(checksOf("PENDING")).toBe("pending");
    expect(checksOf("EXPECTED")).toBe("pending");
  });

  it("says none when nothing ran", () => {
    expect(checksOf(null)).toBe("none");
    expect(checksOf(undefined)).toBe("none");
  });
});

describe("parsePulls", () => {
  const node = (extra: object) => ({
    number: 1,
    title: "t",
    url: "u",
    isDraft: false,
    updatedAt: "2026-11-30T00:00:00Z",
    reviewDecision: null,
    headRefName: "h",
    baseRefName: "main",
    author: { login: "sana" },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    ...extra,
  });
  const answer = (nodes: object[], totalCount = nodes.length) =>
    JSON.stringify({ data: { repository: { pullRequests: { totalCount, nodes } } } });

  it("reads the list and the total, which can be larger", () => {
    const list = parsePulls(answer([node({ number: 7 })], 3325));
    expect(list.total).toBe(3325);
    expect(list.pulls).toEqual([
      expect.objectContaining({ number: 7, checks: "passing", author: { login: "sana" } }),
    ]);
    expect(list.pulls[0]).not.toHaveProperty("commits");
  });

  it("copes with no checks, no commits and a deleted author", () => {
    const list = parsePulls(
      answer([
        node({ commits: { nodes: [{ commit: { statusCheckRollup: null } }] } }),
        node({ commits: { nodes: [] }, author: null }),
      ]),
    );
    expect(list.pulls.map((pr) => pr.checks)).toEqual(["none", "none"]);
    expect(list.pulls[1]!.author).toBeNull();
  });
});

describe("ghSetup", () => {
  const account = (extra: object = {}) => ({
    host: "github.com",
    login: "sana",
    active: true,
    state: "success",
    ...extra,
  });

  it("is missing without a version", () => {
    expect(ghSetup({ version: null, hosts: null, problem: null })).toEqual({ kind: "missing" });
  });

  it("is signed out with no accounts anywhere", () => {
    expect(ghSetup({ version: "2.1", hosts: {}, problem: null }).kind).toBe("signedOut");
    expect(ghSetup({ version: "2.1", hosts: { "github.com": [] }, problem: null }).kind).toBe("signedOut");
  });

  it("is ready when an active account works, and reports only active ones", () => {
    const setup = ghSetup({
      version: "2.1",
      hosts: { "github.com": [account(), account({ login: "old", active: false, state: "error" })] },
      problem: null,
    });
    expect(setup).toEqual({ kind: "ready", version: "2.1", accounts: [account()], problem: null });
  });

  it("is ready on one host even when another's sign-in has failed", () => {
    const setup = ghSetup({
      version: "2.1",
      hosts: { "github.com": [account()], "ghe.corp": [account({ host: "ghe.corp", state: "error" })] },
      problem: null,
    });
    expect(setup.kind).toBe("ready");
  });

  it("is broken when every active account has failed", () => {
    const failed = account({ state: "error", error: "token is invalid" });
    expect(ghSetup({ version: "2.1", hosts: { "github.com": [failed] }, problem: null })).toEqual({
      kind: "broken",
      version: "2.1",
      accounts: [failed],
    });
  });

  it("goes ahead when gh is too old to say who it is", () => {
    expect(ghSetup({ version: "2.20.0", hosts: null, problem: "unknown flag: --json" })).toEqual({
      kind: "ready",
      version: "2.20.0",
      accounts: [],
      problem: "unknown flag: --json",
    });
  });
});
