// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GhStatus } from "../lib/api";
import { SettingsProvider } from "../lib/settings";
import type { PullRequest } from "../lib/pulls";
import type { MenuEntry, MenuItem } from "./ContextMenu";
import type { DialogSpec } from "./Dialog";
import { PullRequests } from "./PullRequests";

const ghStatus = vi.fn<() => Promise<GhStatus>>();
const signedIn: GhStatus = {
  version: "2.106.0",
  hosts: { "github.com": [{ host: "github.com", login: "sana", active: true, state: "success", scopes: "repo" }] },
  problem: null,
};
const gh = vi.fn<(dir: string, args: string[]) => Promise<string>>();

vi.mock("../lib/api", () => ({
  api: {
    loadSettings: () => Promise.resolve({}),
    saveSettings: () => Promise.resolve(),
    gh: (dir: string, args: string[]) => gh(dir, args),
    ghStatus: () => ghStatus(),
  },
}));

const pr = (number: number, title: string, extra: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title,
  author: { login: "sana" },
  headRefName: `feat/${number}`,
  baseRefName: "main",
  isDraft: false,
  url: `https://github.com/acme/x/pull/${number}`,
  reviewDecision: "REVIEW_REQUIRED",
  checks: "passing",
  updatedAt: new Date().toISOString(),
  isCrossRepository: false,
  mine: false,
  awaitsMe: false,
  stack: null,
  ...extra,
});

/** The open pull requests gh finds, per folder. A string is an error. */
let lists: Record<string, PullRequest[] | string>;
let totals: Record<string, number>;

const STATE = { passing: "SUCCESS", failing: "FAILURE", pending: "PENDING", none: null } as const;

/** What GitHub's GraphQL API answers with, for those. */
const graphql = (pulls: PullRequest[], total = pulls.length) =>
  JSON.stringify({
    data: {
      repository: {
        pullRequests: {
          totalCount: total,
          nodes: pulls.map(({ checks, stack, mine, awaitsMe, ...pr }) => ({
            ...pr,
            viewerDidAuthor: mine,
            viewerLatestReviewRequest: awaitsMe ? { id: "r" } : null,
            stack: stack && { number: stack.number, size: stack.size, baseRefName: stack.base },
            stackEntry: stack && { position: stack.position },
            commits: { nodes: [{ commit: { statusCheckRollup: STATE[checks] && { state: STATE[checks] } } }] },
          })),
        },
      },
    },
  });

const repos = [
  { path: "/w/api", name: "" },
  { path: "/w/web", name: "Website" },
  { path: "/w/infra", name: "" },
];

let host: HTMLDivElement;
let root: Root;
let onMenu: ReturnType<typeof vi.fn<(x: number, y: number, entries: MenuEntry[]) => void>>;
let onConfirm: ReturnType<typeof vi.fn<(spec: DialogSpec) => void>>;
let onBrowse: ReturnType<typeof vi.fn<(url: string) => void>>;
let perform: ReturnType<typeof vi.fn<(label: string, action: () => Promise<unknown>) => Promise<boolean>>>;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);

  lists = {
    "/w/api": [
      pr(412, "Rate-limit search", { reviewDecision: "APPROVED" }),
      pr(401, "WIP webhooks", { isDraft: true, author: { login: "omar" } }),
    ],
    "/w/web": [pr(88, "Fix Safari checkout", { headRefName: "fix/safari" })],
    "/w/infra":
      'error parsing "owner" value: none of the git remotes configured for this repository point to a known GitHub host',
  };
  totals = {};
  ghStatus.mockReset();
  ghStatus.mockResolvedValue(signedIn);
  gh.mockReset();
  gh.mockImplementation(async (dir, args) => {
    if (args[0] !== "api") return "";
    const answer = lists[dir] ?? [];
    if (typeof answer === "string") throw answer;
    return graphql(answer, totals[dir]);
  });

  onMenu = vi.fn();
  onConfirm = vi.fn();
  onBrowse = vi.fn();
  perform = vi.fn(async (_label, action) => {
    await action();
    return true;
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const tick = (ms = 5) => act(() => new Promise((r) => setTimeout(r, ms)));

async function mount(list = repos) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <SettingsProvider>
          <PullRequests
            repos={list}
            keyboardActive
            perform={perform}
            onMenu={onMenu}
            onConfirm={onConfirm}
            onBrowse={onBrowse}
          />
        </SettingsProvider>
      </QueryClientProvider>,
    );
  });
  // The lists arrive, then the bindings go live a tick later.
  await tick(20);
}

const press = (key: string) =>
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
  });

const rows = () => [...host.querySelectorAll<HTMLElement>("[data-pull]")];
const cursorRow = () => rows().find((row) => row.className.includes("bg-select"));
const ghCallsFor = (verb: string) =>
  gh.mock.calls.filter(([, args]) => (verb === "list" ? args[0] === "api" : args[0] === "pr" && args[1] === verb));
const item = (entries: MenuEntry[], label: string) =>
  entries.find((entry): entry is MenuItem => entry !== "separator" && entry.label === label)!;

describe("PullRequests", () => {
  it("asks GitHub for open pull requests in every repository's folder", async () => {
    await mount();

    expect(ghCallsFor("list").map(([dir]) => dir).sort()).toEqual(["/w/api", "/w/infra", "/w/web"]);
    const args = ghCallsFor("list")[0]![1];
    expect(args.slice(0, 6)).toEqual(["api", "graphql", "-F", "owner={owner}", "-F", "repo={repo}"]);
    expect(args[7]).toMatch(/^query=.*pullRequests\(states: OPEN, first: 50/s);
  });

  it("says how many more are open than were read", async () => {
    totals["/w/web"] = 3325;
    await mount();

    expect(host.textContent).toContain("Website1 of 3,325, the newest");
    expect(host.textContent).not.toContain("api2 of");
    expect(host.querySelector("h1 + span")?.textContent).toBe((2 + 3325).toLocaleString());
  });

  it("shows a pull request whose author's account is gone", async () => {
    lists["/w/web"] = [pr(5, "Orphan", { author: null })];
    await mount();

    expect(rows()[2]!.textContent).toContain("ghost");
  });

  it("groups them under each repository, with a count, in shelf order", async () => {
    await mount();

    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining("#412Rate-limit search"),
      expect.stringContaining("WIP webhooks"),
      expect.stringContaining("#88Fix Safari checkout"),
    ]);
    expect(host.textContent).toContain("api2");
    expect(host.textContent).toContain("Website1");
    expect(host.querySelector("h1 + span")?.textContent).toBe("3");
  });

  it("says nothing about a repository that is not on GitHub, or whose folder has gone", async () => {
    lists["/w/gone"] = "/w/gone no longer exists";
    await mount([...repos, { path: "/w/gone", name: "" }]);

    expect(host.textContent).not.toContain("known GitHub host");
    expect(host.textContent).not.toContain("no longer exists");
    expect(host.textContent).not.toContain("infra");
  });

  it("does show a real failure, against the repository it came from", async () => {
    lists["/w/web"] = "HTTP 401: Bad credentials";
    await mount();

    expect(host.textContent).toContain("Website: HTTP 401: Bad credentials");
    expect(rows()).toHaveLength(2);
  });

  it("filters by title, branch, author and repository", async () => {
    await mount();
    const filter = host.querySelector<HTMLInputElement>('[data-filter="pulls"]')!;
    const type = async (text: string) => {
      await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        set.call(filter, text);
        filter.dispatchEvent(new Event("input", { bubbles: true }));
      });
      return rows().map((row) => row.dataset.pull!.split("/").pop());
    };

    expect(await type("safari")).toEqual(["88"]);
    expect(await type("omar")).toEqual(["401"]);
    expect(await type("Website")).toEqual(["88"]);
    expect(await type("nothing like it")).toEqual([]);
    expect(host.textContent).toContain("Nothing matches “nothing like it”.");
  });

  it("keeps two clones of one repository apart", async () => {
    lists = { "/w/api": [pr(1, "Shared"), pr(2, "Other")], "/w/web": [pr(1, "Shared"), pr(2, "Other")] };
    // React says so when two rows share a key, and then leaves ghosts behind.
    const complaint = vi.spyOn(console, "error").mockImplementation(() => {});
    await mount(repos.slice(0, 2));
    const filter = host.querySelector<HTMLInputElement>('[data-filter="pulls"]')!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

    for (const [text, count] of [["Website", 2], ["Shared", 2], ["", 4]] as const) {
      await act(async () => {
        set.call(filter, text);
        filter.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(rows()).toHaveLength(count);
    }
    expect(complaint.mock.calls.filter(([text]) => /same key/.test(String(text)))).toEqual([]);
    complaint.mockRestore();
  });

  it("moves with J and K and opens the one in front with Enter", async () => {
    await mount();

    expect(cursorRow()?.dataset.pull).toContain("/412");
    await press("j");
    await press("j");
    expect(cursorRow()?.dataset.pull).toContain("/88");
    await press("j");
    expect(cursorRow()?.dataset.pull).toContain("/88");
    await press("k");
    await press("Enter");
    expect(onBrowse).toHaveBeenCalledWith("https://github.com/acme/x/pull/401");
  });

  it("only shows the buttons on the row in front", async () => {
    await mount();
    const actions = (row: HTMLElement) => row.lastElementChild!.className;

    expect(actions(rows()[0]!)).not.toContain("invisible");
    expect(actions(rows()[1]!)).toContain("invisible");
  });

  it("checks out, approves and re-reads that repository's list", async () => {
    await mount();
    const before = ghCallsFor("list").length;

    await press(" ");
    await tick();
    expect(gh).toHaveBeenCalledWith("/w/api", ["pr", "checkout", "412"]);
    expect(perform).toHaveBeenCalledWith("Check out #412 in api", expect.any(Function));

    await press("a");
    await tick();
    expect(gh).toHaveBeenCalledWith("/w/api", ["pr", "review", "412", "--approve"]);
    expect(ghCallsFor("list").length).toBeGreaterThan(before);
  });

  it("turns a draft ready, and a ready one back into a draft", async () => {
    await mount();

    await press("w");
    await tick();
    expect(gh).toHaveBeenCalledWith("/w/api", ["pr", "ready", "412", "--undo"]);

    await press("j");
    await press("w");
    await tick();
    expect(gh).toHaveBeenCalledWith("/w/api", ["pr", "ready", "401"]);
  });

  it("merges by whichever method is picked from the menu", async () => {
    await mount();

    await press("m");
    const entries = onMenu.mock.calls[0]![2];
    expect(entries.map((e) => (e === "separator" ? e : e.label))).toEqual([
      "Squash and merge",
      "Create a merge commit",
      "Rebase and merge",
    ]);

    for (const [label, flag] of [
      ["Squash and merge", "--squash"],
      ["Create a merge commit", "--merge"],
      ["Rebase and merge", "--rebase"],
    ]) {
      await act(async () => item(entries, label).onClick());
      expect(gh).toHaveBeenCalledWith("/w/api", ["pr", "merge", "412", flag]);
    }
  });

  it("will not offer to merge a draft", async () => {
    await mount();

    await press("j");
    await press("m");
    const entries = onMenu.mock.calls[0]![2];
    expect(entries.every((e) => e !== "separator" && e.disabled)).toBe(true);
    expect(rows()[1]!.querySelector<HTMLButtonElement>("button:nth-child(2)")!.disabled).toBe(true);
  });

  it("marks the merge button when the pull request is ready to go", async () => {
    await mount();
    const merge = (row: HTMLElement) =>
      [...row.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Merge"))!;

    expect(merge(rows()[0]!).className).toContain("btn-primary"); // approved, green
    expect(merge(rows()[2]!).className).not.toContain("btn-primary"); // needs review
  });

  it("asks before closing, and only closes once confirmed", async () => {
    await mount();

    await press("x");
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(ghCallsFor("close")).toHaveLength(0);

    const spec = onConfirm.mock.calls[0]![0];
    expect(spec.danger).toBe(true);
    await act(async () => spec.onConfirm({}));
    expect(gh).toHaveBeenCalledWith("/w/api", ["pr", "close", "412"]);
  });

  it("offers every action from the row's menu", async () => {
    await mount();
    const row = rows()[2]!;

    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 6 }));
    });
    const entries = onMenu.mock.calls[0]![2];
    expect(entries.filter((e) => e !== "separator").map((e) => e.label)).toEqual([
      "Open on GitHub",
      "Check out",
      "Squash and merge",
      "Create a merge commit",
      "Rebase and merge",
      "Stack a branch on this…",
      "Approve",
      "Convert to draft",
      "Close…",
    ]);

    await act(async () => item(entries, "Open on GitHub").onClick());
    expect(onBrowse).toHaveBeenCalledWith("https://github.com/acme/x/pull/88");
  });

  it("opens a pull request when its row is clicked, but not when a button on it is", async () => {
    await mount();
    const row = rows()[0]!;

    await act(async () => row.querySelector("button")!.click());
    expect(onBrowse).not.toHaveBeenCalled();
    expect(gh).toHaveBeenCalledWith("/w/api", ["pr", "checkout", "412"]);

    await act(async () => row.click());
    expect(onBrowse).toHaveBeenCalledWith("https://github.com/acme/x/pull/412");
  });

  it("says which gh and which account the list is read with", async () => {
    await mount();

    expect(host.textContent).toContain("GitHub CLI 2.106.0");
    expect(host.textContent).toContain("signed in as sana");
    expect(host.textContent).not.toContain("on github.com");
  });

  it("names the host of an account that is not on github.com", async () => {
    ghStatus.mockResolvedValue({
      ...signedIn,
      hosts: { "ghe.corp": [{ host: "ghe.corp", login: "s.khan", active: true, state: "success" }] },
    });
    await mount();

    expect(host.textContent).toContain("signed in as s.khan on ghe.corp");
  });

  describe("without gh installed", () => {
    beforeEach(() => ghStatus.mockResolvedValue({ version: null, hosts: null, problem: null }));

    it("explains, shows how to install and sign in, and reads no repository", async () => {
      await mount();

      expect(host.textContent).toContain("The GitHub CLI is not installed");
      expect(host.textContent).toContain("gh auth login");
      expect(host.textContent).toContain("cli.github.com");
      expect(host.querySelectorAll("code").length).toBeGreaterThan(1);
      expect(ghCallsFor("list")).toHaveLength(0);
      expect(rows()).toHaveLength(0);
      expect(host.textContent).not.toContain("No open pull requests");
    });

    it("shows the list once a check finds it installed", async () => {
      await mount();
      ghStatus.mockResolvedValue(signedIn);

      await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Check again")!.click());
      await tick(20);

      expect(host.textContent).not.toContain("not installed");
      expect(rows()).toHaveLength(3);
    });

    it("opens the download page", async () => {
      await mount();
      await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "cli.github.com")!.click());
      expect(onBrowse).toHaveBeenCalledWith("https://cli.github.com");
    });
  });

  it("asks to sign in when gh holds no account", async () => {
    ghStatus.mockResolvedValue({ version: "2.106.0", hosts: {}, problem: null });
    await mount();

    expect(host.textContent).toContain("Sign in to GitHub");
    expect(host.textContent).toContain("2.106.0 is installed");
    expect(host.querySelector("code")?.textContent).toBe("gh auth login");
    expect(ghCallsFor("list")).toHaveLength(0);
  });

  it("says which sign-in has stopped working, and how to redo it", async () => {
    ghStatus.mockResolvedValue({
      version: "2.106.0",
      hosts: {
        "ghe.corp": [
          { host: "ghe.corp", login: "s.khan", active: true, state: "error", error: "HTTP 401: Bad credentials" },
        ],
      },
      problem: null,
    });
    await mount();

    expect(host.textContent).toContain("GitHub sign-in needs attention");
    expect(host.textContent).toContain("s.khan on ghe.corp: HTTP 401: Bad credentials");
    expect(host.querySelector("code")?.textContent).toBe("gh auth login --hostname ghe.corp");
    expect(ghCallsFor("list")).toHaveLength(0);
  });

  it("points at the environment variable when that is where the bad token is", async () => {
    ghStatus.mockResolvedValue({
      version: "2.106.0",
      hosts: {
        "github.com": [
          { host: "github.com", login: "", active: true, state: "error", error: "401", tokenSource: "GH_TOKEN" },
          { host: "github.com", login: "sana", active: false, state: "success", tokenSource: "keyring" },
        ],
      },
      problem: null,
    });
    await mount();

    expect(host.textContent).toContain("The token in GH_TOKEN for github.com");
    expect(host.textContent).toContain("Replace or remove the token");
    expect(host.querySelector("code")).toBeNull();
  });

  it("goes ahead, with a warning, when gh is too old to say who it is", async () => {
    ghStatus.mockResolvedValue({ version: "2.20.0", hosts: null, problem: "unknown flag: --json" });
    await mount();

    expect(host.textContent).toContain("could not read who it is signed in as (unknown flag: --json)");
    expect(rows()).toHaveLength(3);
  });

  it("re-checks gh along with the lists on Refresh", async () => {
    await mount();
    const before = ghStatus.mock.calls.length;

    await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Refresh")!.click());
    await tick(20);

    expect(ghStatus.mock.calls.length).toBeGreaterThan(before);
  });

  describe("stacks", () => {
    const stacked = (number: number, position: number, base: string) =>
      pr(number, `Part ${position}`, {
        headRefName: `s${position}`,
        baseRefName: base,
        stack: { number: 40, size: 2, base: "main", position },
      });
    const text = (entries: MenuEntry[]) => entries.map((e) => (e === "separator" ? e : e.label));

    beforeEach(() => {
      lists = {
        "/w/api": [
          pr(13, "Loose top", { headRefName: "c2", baseRefName: "c1" }),
          stacked(12, 2, "s1"),
          pr(11, "Loose bottom", { headRefName: "c1" }),
          stacked(10, 1, "main"),
        ],
      };
    });

    it("draws each one together, top first, and offers to stack a run that is not one", async () => {
      await mount([repos[0]!]);

      expect(rows().map((r) => r.dataset.pull!.split("/").pop())).toEqual(["13", "11", "12", "10"]);
      expect(host.textContent).toContain("Stack #40: 2 pull requests into main");
      expect(host.textContent).toContain("2 pull requests built on each other, into main, not stacked yet");

      await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Stack these 2")!.click());
      expect(gh).toHaveBeenCalledWith("/w/api", [
        "api", "-X", "POST", "repos/{owner}/{repo}/stacks", "-F", "pull_requests[]=11", "-F", "pull_requests[]=13",
      ]);
      expect(onBrowse).not.toHaveBeenCalled();
    });

    it("names everything a merge lands before merging, and never uses gh pr merge for it", async () => {
      await mount([repos[0]!]);
      const answers = gh.getMockImplementation()!;
      gh.mockImplementation(async (dir, args) => {
        if (args.some((a) => a.includes("stackEntry { position }\n      stack { entries"))) {
          const node = (number: number, position: number, state: string) => ({
            position,
            pullRequest: { number, title: `Part ${position}`, state, isDraft: false },
          });
          return JSON.stringify({
            data: { repository: { pullRequest: { stackEntry: { position: 2 }, stack: { entries: { nodes: [node(12, 2, "OPEN"), node(10, 1, "OPEN")] } } } } },
          });
        }
        if (args[2] === "PUT") return JSON.stringify({ status: "merged", details: { message: "Pull request was merged." } });
        return answers(dir, args);
      });

      await press("j");
      await press("j");
      await press("m");
      const entries = onMenu.mock.calls[0]![2];
      expect(text(entries)).toEqual(["Squash and merge…", "Create a merge commit…", "Rebase and merge…"]);
      await act(async () => item(entries, "Squash and merge…").onClick());
      await tick();

      const spec = onConfirm.mock.calls[0]![0];
      expect(spec.title).toBe("Merge 2 pull requests");
      expect(spec.message).toMatch(/#10 {2}Part 1\n#12 {2}Part 2/);
      expect(gh.mock.calls.some(([, args]) => args[2] === "PUT")).toBe(false);

      await act(async () => spec.onConfirm({}));
      expect(gh).toHaveBeenCalledWith("/w/api", [
        "api", "-X", "PUT", "repos/{owner}/{repo}/pulls/12/merge-async", "-F", "merge_method=squash",
      ]);
      expect(ghCallsFor("merge")).toHaveLength(0);
    });

    it("builds only on the top, and asks before taking a stack apart", async () => {
      await mount([repos[0]!]);

      await press("j");
      await press("j");
      await press("l");
      const top = onMenu.mock.calls[0]![2];
      expect(text(top)).toEqual(["Stack a branch on this…", "Unstack #40…"]);
      expect(item(top, "Stack a branch on this…").disabled).toBe(false);

      await press("j");
      await press("l");
      expect(item(onMenu.mock.calls[1]![2], "Stack a branch on this…").disabled).toBe(true);

      await act(async () => item(top, "Unstack #40…").onClick());
      expect(gh).not.toHaveBeenCalledWith("/w/api", expect.arrayContaining(["POST"]));
      await act(async () => onConfirm.mock.calls[0]![0].onConfirm({}));
      expect(gh).toHaveBeenCalledWith("/w/api", ["api", "-X", "POST", "repos/{owner}/{repo}/stacks/40/unstack"]);
    });
  });

  it("narrows to yours, to review and ready, by click or by V, each with its count", async () => {
    lists["/w/web"] = [
      pr(88, "Mine", { mine: true }),
      pr(89, "Asked of me", { awaitsMe: true }),
      pr(90, "Approved but red", { reviewDecision: "APPROVED", checks: "failing" }),
    ];
    await mount();
    const views = () => [...host.querySelectorAll<HTMLButtonElement>("[aria-pressed]")];
    const numbers = () => rows().map((row) => row.dataset.pull!.split("/").pop());

    expect(views().map((b) => b.textContent)).toEqual(["All", "Yours1", "To review1", "Ready to merge1"]);

    await act(async () => views()[1]!.click());
    expect(numbers()).toEqual(["88"]);
    await press("v");
    expect(numbers()).toEqual(["89"]);
    await press("v");
    expect(numbers()).toEqual(["412"]);
    await press("v");
    expect(rows()).toHaveLength(5);

    lists["/w/web"] = [];
    await act(async () => views()[1]!.click());
    await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Refresh")!.click());
    await tick(20);
    expect(host.textContent).toContain("You have no open pull requests.");
  });

  it("says when there is nothing open", async () => {
    lists = { "/w/api": [] };
    await mount([repos[0]!]);
    expect(host.textContent).toContain("No open pull requests.");
  });

  it("says when there are no repositories at all", async () => {
    await mount([]);
    expect(host.textContent).toContain("No repositories on the shelf yet.");
  });
});
