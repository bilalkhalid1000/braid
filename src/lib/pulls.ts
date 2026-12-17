/** Open pull requests across every repository on the shelf, read through the
 *  GitHub CLI in each repository's folder. */

import { api, type GhAccount, type GhStatus } from "./api";
import type { Block } from "./stacks";

/** The pull request list's tab. Not a path, like the repository list's. */
export const PULLS_TAB = "braid://pull-requests";

/** How many to read per repository. A busy repository has thousands open,
 *  and GitHub times out long before a list that size would be useful. */
export const PAGE = 50;

/* One request per repository, asking only for the combined check state.
   `gh pr list --json statusCheckRollup` reads every check on every pull
   request instead, and GitHub answered that with a 504 for a large one.
   `{owner}` and `{repo}` are filled in by gh from the folder's remotes. */
const query = (extra: string) => `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: OPEN, first: ${PAGE}, orderBy: {field: CREATED_AT, direction: DESC}) {
      totalCount
      nodes {
        number title url isDraft updatedAt reviewDecision headRefName baseRefName isCrossRepository
        viewerDidAuthor viewerLatestReviewRequest { id }
        ${extra}
        author { login }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;

const STACK = "stack { number size baseRefName } stackEntry { position }";

export type Checks = "none" | "pending" | "failing" | "passing";

export interface PullRequest {
  number: number;
  title: string;
  /** Null for a pull request whose author's account has been deleted. */
  author: { login: string } | null;
  headRefName: string;
  baseRefName: string;
  isDraft: boolean;
  url: string;
  reviewDecision: null | "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED";
  checks: Checks;
  updatedAt: string;
  /** From a fork, whose branches are not this repository's. */
  isCrossRepository: boolean;
  /** Opened by the account gh is signed in as. */
  mine: boolean;
  /** That account has been asked to review it, and has not yet. */
  awaitsMe: boolean;
  /** Its place in a stack, counted from 1 at the bottom. */
  stack: { number: number; size: number; base: string; position: number } | null;
}

export interface PullList {
  pulls: PullRequest[];
  /** Every open one, which can be more than were read. */
  total: number;
}

type Node = Omit<PullRequest, "checks" | "stack" | "mine" | "awaitsMe"> & {
  viewerDidAuthor?: boolean;
  viewerLatestReviewRequest?: { id: string } | null;
  stack?: { number: number; size: number; baseRefName: string } | null;
  stackEntry?: { position: number } | null;
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
};

/** GitHub's combined state for the head commit, in one word. */
export function checksOf(state: string | null | undefined): Checks {
  switch (state) {
    case "SUCCESS":
      return "passing";
    case "FAILURE":
    case "ERROR":
      return "failing";
    case "PENDING":
    case "EXPECTED":
      return "pending";
    default:
      return "none";
  }
}

/** Read the answer to the query above. */
export function parsePulls(text: string): PullList {
  const list = JSON.parse(text).data.repository.pullRequests;
  return {
    total: list.totalCount,
    pulls: (list.nodes as Node[]).map(({ commits, stack, stackEntry, viewerDidAuthor, viewerLatestReviewRequest, ...pr }) => ({
      ...pr,
      mine: viewerDidAuthor === true,
      awaitsMe: Boolean(viewerLatestReviewRequest),
      stack:
        stack && stackEntry
          ? { number: stack.number, size: stack.size, base: stack.baseRefName, position: stackEntry.position }
          : null,
      checks: checksOf(commits.nodes[0]?.commit.statusCheckRollup?.state),
    })),
  };
}

const read = (dir: string, extra: string) =>
  api.gh(dir, ["api", "graphql", "-F", "owner={owner}", "-F", "repo={repo}", "-f", `query=${query(extra)}`]);

export async function listPulls(dir: string): Promise<PullList> {
  try {
    return parsePulls(await read(dir, STACK));
  } catch (error) {
    // A GitHub Enterprise Server from before stacks refuses the whole query
    // over a field it has not heard of.
    if (!/field '?stack(Entry)?'? doesn't exist/i.test(String(error))) throw error;
    return parsePulls(await read(dir, ""));
  }
}

const passes = (pr: PullRequest) =>
  !pr.isDraft && pr.checks !== "failing" && pr.checks !== "pending" && pr.reviewDecision === "APPROVED";

/** Approved, green and not a draft: merging is the obvious next step. Merging
 *  one in a stack lands those below it too, so they have to be ready as well. */
export function isReady(pr: PullRequest, block: Block | null): boolean {
  if (!block) return passes(pr);
  // Built on a stack it has not joined: that one has to land first.
  if (block.kind === "chain" && block.stack !== null) return false;
  return block.pulls.slice(0, block.pulls.indexOf(pr) + 1).every(passes);
}

export type PullView = "all" | "mine" | "review" | "ready";

/** The questions the list gets opened with. */
export const PULL_VIEWS: {
  id: PullView;
  label: string;
  empty: string;
  holds: (pr: PullRequest, block: Block | null) => boolean;
}[] = [
  { id: "all", label: "All", empty: "No open pull requests.", holds: () => true },
  { id: "mine", label: "Yours", empty: "You have no open pull requests.", holds: (pr) => pr.mine },
  { id: "review", label: "To review", empty: "Nobody is waiting on a review from you.", holds: (pr) => pr.awaitsMe },
  { id: "ready", label: "Ready to merge", empty: "Nothing is both approved and passing.", holds: isReady },
];

export type MergeMethod = "squash" | "merge" | "rebase";

const pr = (dir: string, ...args: string[]) => api.gh(dir, ["pr", ...args]);

/** Every action takes the number; gh finds the repository from the folder. */
export const pullActions = {
  merge: (dir: string, n: number, method: MergeMethod) => pr(dir, "merge", String(n), `--${method}`),
  approve: (dir: string, n: number) => pr(dir, "review", String(n), "--approve"),
  ready: (dir: string, n: number) => pr(dir, "ready", String(n)),
  draft: (dir: string, n: number) => pr(dir, "ready", String(n), "--undo"),
  close: (dir: string, n: number) => pr(dir, "close", String(n)),
  checkout: (dir: string, n: number) => pr(dir, "checkout", String(n)),
};

/** Whether the pull request list can be read, and if not, what to do first. */
export type GhSetup =
  | { kind: "missing" }
  | { kind: "signedOut"; version: string }
  /** Signed in, but no account works: an expired or revoked token. */
  | { kind: "broken"; version: string; accounts: GhAccount[] }
  /** Usable. `problem` is set when gh is too old to say who it is signed in
   *  as, which is worth a mention but not a reason to stop. */
  | { kind: "ready"; version: string; accounts: GhAccount[]; problem: string | null };

export function ghSetup(status: GhStatus): GhSetup {
  const version = status.version;
  if (version === null) return { kind: "missing" };
  if (status.hosts === null) return { kind: "ready", version, accounts: [], problem: status.problem };

  const accounts = Object.values(status.hosts).flat();
  if (accounts.length === 0) return { kind: "signedOut", version };

  // gh uses the active account on each host; another that works does not help.
  const active = accounts.filter((account) => account.active);
  return active.some((account) => account.state === "success")
    ? { kind: "ready", version, accounts: active, problem: null }
    : { kind: "broken", version, accounts: active.length ? active : accounts };
}
