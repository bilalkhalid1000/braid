import { beforeEach, describe, expect, it, vi } from "vitest";

import { isReady, listPulls, type PullRequest } from "./pulls";
import { arrange, cannotStackOn, freeBranches, landsWith, mergeStacked, stackBranch } from "./stacks";

const gh = vi.fn<(dir: string, args: string[]) => Promise<string>>();
vi.mock("./api", () => ({ api: { gh: (dir: string, args: string[]) => gh(dir, args) } }));

beforeEach(() => void gh.mockReset());

const pr = (number: number, head: string, base: string, extra: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title: head,
  author: null,
  headRefName: head,
  baseRefName: base,
  isDraft: false,
  url: `https://github.com/a/b/pull/${number}`,
  reviewDecision: null,
  checks: "none",
  updatedAt: "",
  isCrossRepository: false,
  mine: false,
  awaitsMe: false,
  stack: null,
  ...extra,
});
const at = (position: number, size = 3) => ({ stack: { number: 9, size, base: "main", position } });
const shape = (pulls: PullRequest[]) =>
  arrange(pulls).map(({ pr, block }) => `${pr.number}${block ? ` ${block.kind}${block.stack ?? ""}/${block.size}` : ""}`);

describe("isReady", () => {
  const approved = { reviewDecision: "APPROVED" } as const;
  const ready = (pulls: PullRequest[]) =>
    arrange(pulls).filter(({ pr, block }) => isReady(pr, block)).map(({ pr }) => pr.number);

  it("asks the same of everything that would land with it", () => {
    const top = pr(6, "s3", "s2", { ...approved, ...at(3) });
    const bottom = pr(4, "s1", "main", { ...approved, ...at(1) });
    expect(ready([top, pr(5, "s2", "s1", at(2)), bottom])).toEqual([4]);
    expect(ready([top, pr(5, "s2", "s1", { ...approved, ...at(2) }), bottom])).toEqual([6, 5, 4]);
  });

  it("asks it of a run that is not a stack yet, and leaves out one waiting on a stack", () => {
    expect(ready([pr(2, "b", "a", approved), pr(1, "a", "main")])).toEqual([]);
    expect(ready([pr(7, "new", "s3", approved), pr(6, "s3", "s2", { ...approved, ...at(3) })])).toEqual([6]);
  });
});

describe("arrange", () => {
  it("leaves a list with no stacks as it was", () => {
    expect(shape([pr(3, "c", "main"), pr(2, "b", "main")])).toEqual(["3", "2"]);
  });

  it("gathers a stack where its newest member was, top first, whatever was read of it", () => {
    expect(shape([pr(8, "x", "main"), pr(5, "s2", "s1", at(2)), pr(4, "y", "main"), pr(6, "s3", "s2", at(3))])).toEqual([
      "8", "6 stack9/3", "5 stack9/3", "4",
    ]);
  });

  it("finds a run of branches built on each other", () => {
    expect(shape([pr(3, "c", "b"), pr(2, "b", "a"), pr(1, "a", "main")])).toEqual(["3 chain/3", "2 chain/3", "1 chain/3"]);
  });

  it("offers one built on the top of a stack to that stack", () => {
    const list = [pr(7, "new", "s3"), pr(6, "s3", "s2", at(3)), pr(5, "s2", "s1", at(2))];
    expect(shape(list)).toEqual(["7 chain9/1", "6 stack9/3", "5 stack9/3"]);
    // Not on the middle of one: a stack is a line.
    expect(shape([pr(7, "new", "s2"), ...list.slice(1)])[0]).toBe("7");
  });

  it("stops at a fork in the branches", () => {
    expect(shape([pr(3, "c", "a"), pr(2, "b", "a"), pr(1, "a", "main")])).toEqual(["3", "2", "1"]);
  });

  it("is not fooled by a fork's branch of the same name, or by a loop", () => {
    expect(shape([pr(2, "b", "main"), pr(1, "main", "main", { isCrossRepository: true })])).toEqual(["2", "1"]);
    expect(shape([pr(2, "b", "a"), pr(1, "a", "b")])).toEqual(["2", "1"]);
  });
});

it("only builds on the top, and never on a fork", () => {
  const [top, bottom] = arrange([pr(2, "b", "a"), pr(1, "a", "main")]);
  expect(cannotStackOn(top!.pr, top!.block)).toBeNull();
  expect(cannotStackOn(bottom!.pr, bottom!.block)).toMatch(/already built on/);
  expect(cannotStackOn(pr(5, "s2", "s1", at(2)), null)).toMatch(/top of a stack/);
  expect(cannotStackOn(pr(5, "f", "main", { isCrossRepository: true }), null)).toMatch(/forks/);
});

const calls = () => gh.mock.calls.map(([, args]) => args.join(" "));
const answer = (status: string, message = "", uuid?: string) => JSON.stringify({ status, details: { message, uuid } });

describe("mergeStacked", () => {
  it("asks after the merge until it is done", async () => {
    gh.mockResolvedValueOnce(answer("pending", "", "ab-1"))
      .mockResolvedValueOnce(answer("pending", "", "ab-1"))
      .mockResolvedValueOnce(answer("merged", "Pull request was merged."));

    await expect(mergeStacked("/d", 7, "squash", { every: 0 })).resolves.toBe("Pull request was merged.");
    expect(calls()).toEqual([
      "api -X PUT repos/{owner}/{repo}/pulls/7/merge-async -F merge_method=squash",
      "api -X GET repos/{owner}/{repo}/pulls/7/merge-async/ab-1",
      "api -X GET repos/{owner}/{repo}/pulls/7/merge-async/ab-1",
    ]);
  });

  it("fails with GitHub's reason, and does not wait for ever", async () => {
    gh.mockResolvedValueOnce(answer("pending", "", "a")).mockResolvedValueOnce(answer("failed", "Merge conflict"));
    await expect(mergeStacked("/d", 7, "merge", { every: 0 })).rejects.toThrow("Merge conflict");

    gh.mockResolvedValue(answer("pending", "", "a"));
    await expect(mergeStacked("/d", 7, "merge", { every: 0, tries: 3 })).resolves.toContain("still merging");
  });
});

it("lists what a merge lands: this one and the open ones below", async () => {
  const node = (position: number, number: number, state = "OPEN") => ({
    position,
    pullRequest: { number, title: `t${number}`, state, isDraft: false },
  });
  const nodes = [node(4, 14), node(3, 13), node(1, 11, "MERGED"), node(2, 12), { position: 2, pullRequest: null }];
  gh.mockResolvedValue(
    JSON.stringify({ data: { repository: { pullRequest: { stackEntry: { position: 3 }, stack: { entries: { nodes } } } } } }),
  );
  expect((await landsWith("/d", 13)).map((e) => e.number)).toEqual([12, 13]);

  gh.mockResolvedValue(JSON.stringify({ data: { repository: { pullRequest: { stackEntry: null, stack: null } } } }));
  await expect(landsWith("/d", 13)).rejects.toThrow("no longer in a stack");
});

describe("stackBranch", () => {
  const values = { head: "next", title: "Next", draft: true };
  const open = () => gh.mockResolvedValueOnce("https://github.com/a/b/pull/20\n").mockResolvedValueOnce("{}");

  it("opens the pull request onto the branch below, then stacks both", async () => {
    open();
    await stackBranch("/d", pr(1, "a", "main"), null, values);
    expect(gh.mock.calls[0]![1]).toEqual([
      "pr", "create", "--base", "a", "--head", "next", "--title", "Next", "--body", "", "--draft",
    ]);
    expect(calls()[1]).toBe("api -X POST repos/{owner}/{repo}/stacks -F pull_requests[]=1 -F pull_requests[]=20");
  });

  it("adds to the stack it is in, and brings a chain along", async () => {
    open();
    await stackBranch("/d", pr(6, "s3", "s2", at(3)), null, values);
    expect(calls()[1]).toBe("api -X POST repos/{owner}/{repo}/stacks/9/add -F pull_requests[]=20");

    gh.mockReset();
    open();
    const top = arrange([pr(2, "b", "a"), pr(1, "a", "main")])[0]!;
    await stackBranch("/d", top.pr, top.block, values);
    expect(calls()[1]).toMatch(/\/stacks -F pull_requests\[\]=1 -F pull_requests\[\]=2 -F pull_requests\[\]=20$/);
  });

  it("says the pull request is open when only the stacking failed", async () => {
    gh.mockResolvedValueOnce("https://github.com/a/b/pull/20").mockRejectedValueOnce("HTTP 422");
    await expect(stackBranch("/d", pr(1, "a", "main"), null, values)).rejects.toThrow(/Opened #20.*HTTP 422/);
  });
});

it("offers pushed branches that have no pull request", async () => {
  const ref = (name: string, totalCount = 0) => ({ name, associatedPullRequests: { totalCount } });
  gh.mockResolvedValue(
    JSON.stringify({ data: { repository: { defaultBranchRef: { name: "main" }, refs: { nodes: [ref("next"), ref("main"), ref("busy", 1)] } } } }),
  );
  expect(await freeBranches("/d")).toEqual(["next"]);
});

it("reads the list without stacks from a server that has none", async () => {
  const empty = JSON.stringify({ data: { repository: { pullRequests: { totalCount: 0, nodes: [] } } } });
  gh.mockRejectedValueOnce("gh: Field 'stack' doesn't exist on type 'PullRequest'").mockResolvedValueOnce(empty);
  await expect(listPulls("/d")).resolves.toEqual({ total: 0, pulls: [] });
  expect(calls()[0]).toContain("stackEntry");
  expect(calls()[1]).not.toContain("stackEntry");

  gh.mockReset();
  gh.mockRejectedValue("HTTP 401");
  await expect(listPulls("/d")).rejects.toBe("HTTP 401");
});
