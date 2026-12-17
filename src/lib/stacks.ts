/** Stacked pull requests: a run of them where each targets the branch of the
 *  one below, reviewed one at a time and merged from the bottom up.
 *
 *  GitHub keeps a stack as an object of its own. Branches that merely target
 *  each other are not one until somebody says so, and until then GitHub checks
 *  each against its own base rather than the bottom's. Both are found here: the
 *  first to be drawn together, the second to be offered. */

import { api } from "./api";
import type { MergeMethod, PullRequest } from "./pulls";

/** Pull requests that belong together in the list. */
export interface Block {
  /** "stack" is one GitHub knows about. "chain" only looks like one. */
  kind: "stack" | "chain";
  /** The stack's number: its own, or for a chain the one it could join. */
  stack: number | null;
  /** The branch the whole run lands on. */
  base: string;
  /** How many are in it, which can be more than were read. */
  size: number;
  /** Those that were read, bottom first. */
  pulls: PullRequest[];
}

/** The open list in the order to show it, with what each belongs to.
 *
 *  A block takes the place of its newest member and is listed top first, which
 *  is the way up GitHub draws a stack and the way history reads. */
export function arrange(pulls: PullRequest[]): { pr: PullRequest; block: Block | null }[] {
  const blocks = new Map<PullRequest, Block>();

  for (const pr of pulls) {
    if (!pr.stack || blocks.has(pr)) continue;
    const number = pr.stack.number;
    const members = pulls
      .filter((other) => other.stack?.number === number)
      .sort((a, b) => a.stack!.position - b.stack!.position);
    const block: Block = { kind: "stack", stack: number, base: pr.stack.base, size: pr.stack.size, pulls: members };
    for (const member of members) blocks.set(member, block);
  }

  // A fork's branch can carry the same name as one here without being it, and
  // GitHub does not stack across forks, so neither end of a chain may be one.
  const local = pulls.filter((pr) => !pr.isCrossRepository);
  const byHead = new Map(local.map((pr) => [pr.headRefName, pr]));
  const loose = local.filter((pr) => !pr.stack);
  const above = (pr: PullRequest) => loose.filter((other) => other.baseRefName === pr.headRefName);

  for (const bottom of loose) {
    const below = byHead.get(bottom.baseRefName);
    // Starts on a branch with no pull request, or on the top of a stack. Two
    // pull requests on one branch are a fork, which a stack cannot hold.
    if (below && !(isTop(below) && above(below).length === 1)) continue;

    const run = [bottom];
    for (;;) {
      const next = above(run[run.length - 1]!);
      if (next.length !== 1 || run.includes(next[0]!)) break;
      run.push(next[0]!);
    }
    if (run.length < 2 && !below) continue;

    const block: Block = {
      kind: "chain",
      stack: below?.stack?.number ?? null,
      base: bottom.baseRefName,
      size: run.length,
      pulls: run,
    };
    for (const member of run) blocks.set(member, block);
  }

  const shown = new Set<Block>();
  return pulls.flatMap<{ pr: PullRequest; block: Block | null }>((pr) => {
    const block = blocks.get(pr) ?? null;
    if (!block) return [{ pr, block }];
    if (shown.has(block)) return [];
    shown.add(block);
    return [...block.pulls].reverse().map((member) => ({ pr: member, block }));
  });
}

/** Nothing in its stack sits on it. Only the top can be built on. */
export const isTop = (pr: PullRequest) => pr.stack !== null && pr.stack.position === pr.stack.size;

/** Whether a branch can be stacked on this one, and if not, why. */
export function cannotStackOn(pr: PullRequest, block: Block | null): string | null {
  if (pr.isCrossRepository) return "GitHub does not stack pull requests from forks";
  if (pr.stack && !isTop(pr)) return "Only the top of a stack can be built on";
  if (block?.kind === "chain" && block.pulls[block.pulls.length - 1] !== pr) {
    return "Another pull request is already built on this one";
  }
  return null;
}

const REPO = "repos/{owner}/{repo}";

/* gh fills in the owner and the name from the folder's remotes, and reads
   `key[]=n` as one more number in a list. */
const rest = async (dir: string, method: "GET" | "POST" | "PUT", path: string, fields: string[] = []) =>
  api.gh(dir, ["api", "-X", method, `${REPO}/${path}`, ...fields.flatMap((field) => ["-F", field])]);

const numbers = (list: number[]) => list.map((n) => `pull_requests[]=${n}`);

/** Make a stack of these, bottom first, or put them on top of one. */
export async function stackPulls(dir: string, list: number[], onto: number | null): Promise<void> {
  // GitHub answers with the whole stack, which nobody wants in a toast.
  await rest(dir, "POST", onto === null ? "stacks" : `stacks/${onto}/add`, numbers(list));
}

/** Take the stack apart. The pull requests stay open, on the bases they have. */
export async function unstack(dir: string, stack: number): Promise<void> {
  await rest(dir, "POST", `stacks/${stack}/unstack`);
}

const graphql = async (dir: string, query: string, ...fields: string[]) =>
  JSON.parse(
    await api.gh(dir, ["api", "graphql", "-F", "owner={owner}", "-F", "repo={repo}", ...fields, "-f", `query=${query}`]),
  ).data.repository;

export interface StackEntry {
  number: number;
  title: string;
  isDraft: boolean;
}

const BELOW = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      stackEntry { position }
      stack { entries(first: 100) { nodes { position pullRequest { number title state isDraft } } } }
    }
  }
}`;

/** What merging this one would land: itself and every open one below it,
 *  bottom first. Asked again rather than read off the list, which may be a
 *  minute old and holds only the newest. */
export async function landsWith(dir: string, number: number): Promise<StackEntry[]> {
  const { pullRequest } = await graphql(dir, BELOW, "-F", `number=${number}`);
  const position: number | undefined = pullRequest.stackEntry?.position;
  const nodes: { position: number; pullRequest: (StackEntry & { state: string }) | null }[] =
    pullRequest.stack?.entries.nodes ?? [];
  if (position === undefined) throw new Error(`#${number} is no longer in a stack. Refresh the list.`);
  return nodes
    .filter((node) => node.position <= position && node.pullRequest?.state === "OPEN")
    .sort((a, b) => a.position - b.position)
    .map(({ pullRequest: pr }) => ({ number: pr!.number, title: pr!.title, isDraft: pr!.isDraft }));
}

const BRANCHES = `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    defaultBranchRef { name }
    refs(refPrefix: "refs/heads/", first: 100, orderBy: {field: TAG_COMMIT_DATE, direction: DESC}) {
      nodes { name associatedPullRequests(states: OPEN, first: 1) { totalCount } }
    }
  }
}`;

/** Pushed branches with no open pull request: what could go on top of one. */
export async function freeBranches(dir: string): Promise<string[]> {
  const { defaultBranchRef, refs } = await graphql(dir, BRANCHES);
  return (refs.nodes as { name: string; associatedPullRequests: { totalCount: number } }[])
    .filter((ref) => ref.associatedPullRequests.totalCount === 0 && ref.name !== defaultBranchRef?.name)
    .map((ref) => ref.name);
}

/** Open a pull request from `head` onto `on`, and stack the two. */
export async function stackBranch(
  dir: string,
  on: PullRequest,
  block: Block | null,
  { head, title, draft }: { head: string; title: string; draft: boolean },
) {
  const url = await api.gh(dir, [
    "pr", "create", "--base", on.headRefName, "--head", head, "--title", title, "--body", "",
    ...(draft ? ["--draft"] : []),
  ]);
  const number = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
  if (!number) throw new Error(`Opened it, but could not read its number to stack it: ${url.trim()}`);

  // A chain is not a stack yet, so it comes along.
  const below = on.stack ? [] : block?.kind === "chain" ? block.pulls.map((pr) => pr.number) : [on.number];
  try {
    await stackPulls(dir, [...below, number], on.stack?.number ?? block?.stack ?? null);
  } catch (error) {
    throw new Error(`Opened #${number}, but GitHub would not stack it: ${String(error)}`);
  }
  return url.trim();
}

interface MergeAnswer {
  status: "pending" | "merged" | "enqueued" | "failed";
  details: { message: string; uuid?: string };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Merge a pull request in a stack, and every open one below it, as one.
 *
 *  `gh pr merge` cannot: it goes through a mutation GitHub does not support
 *  for stacks. This is the call that does, and it answers before it is done,
 *  so it is asked after until it says how it went. */
export async function mergeStacked(
  dir: string,
  number: number,
  method: MergeMethod,
  { every = 1500, tries = 80 } = {},
): Promise<string> {
  const path = `pulls/${number}/merge-async`;
  let answer: MergeAnswer = JSON.parse(await rest(dir, "PUT", path, [`merge_method=${method}`]));
  const uuid = answer.details.uuid;

  for (let i = 0; answer.status === "pending" && uuid && i < tries; i++) {
    await pause(every);
    answer = JSON.parse(await rest(dir, "GET", `${path}/${uuid}`));
  }

  if (answer.status === "failed") throw new Error(answer.details.message);
  return answer.status === "pending" ? "GitHub is still merging it." : answer.details.message;
}
