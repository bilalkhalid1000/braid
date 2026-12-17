import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { displayName, type Bookmark } from "../lib/library";
import { api } from "../lib/api";
import {
  ghSetup,
  isReady,
  listPulls,
  PULL_VIEWS,
  pullActions,
  type MergeMethod,
  type PullRequest,
  type PullView,
} from "../lib/pulls";
import {
  arrange,
  cannotStackOn,
  freeBranches,
  landsWith,
  mergeStacked,
  stackBranch,
  stackPulls,
  unstack,
  type Block,
} from "../lib/stacks";
import { GhSetupPanel, GhStatusLine } from "./GhSetup";
import { shortcutLabel } from "../lib/shortcutLabel";
import { useCommands } from "../lib/useCommands";
import { useSettings } from "../lib/settings";
import { relativeTime } from "./CommitDetail";
import type { DialogSpec } from "./Dialog";
import type { MenuEntry } from "./ContextMenu";
import { FilterInput, matchesFilter } from "./FilterInput";
import { IconBranch, IconCaret } from "./icons";
import { useTip } from "./Tip";

interface Props {
  repos: Bookmark[];
  keyboardActive: boolean;
  /** Run an action under a name, so it shows in the toasts and the log. */
  perform: (label: string, action: () => Promise<unknown>) => Promise<boolean>;
  onMenu: (x: number, y: number, entries: MenuEntry[]) => void;
  onConfirm: (spec: DialogSpec) => void;
  onBrowse: (url: string) => void;
}

interface Row {
  repo: Bookmark;
  pr: PullRequest;
  /** The stack it is in, or the run of branches that could be one. */
  block: Block | null;
}

/** The row on screen. By repository as well as address: two clones of one
 *  repository list the same pull requests. */
const rowElement = ({ repo, pr }: Row) =>
  document.querySelector(`[data-repo="${CSS.escape(repo.path)}"][data-pull="${CSS.escape(pr.url)}"]`);

const FRAME =
  "@container mx-4 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-surface outline-none";
const BAR = "flex min-h-20 flex-none flex-wrap items-center gap-x-6 gap-y-3 border-b border-b-border-soft px-6 py-3";
const LIST = "relative m-0 min-h-0 flex-1 list-none overflow-y-auto p-0 pb-8";
const NOTE = "m-0 flex-none border-b border-b-border-soft px-6 py-3 text-small";

const VIEW =
  "flex items-center gap-3 rounded-[4px] border-0 px-4 py-[3px] text-small whitespace-nowrap cursor-pointer";
const VIEW_ON = "bg-surface font-medium text-text shadow-[0_0_0_1px_var(--color-border)]";
const VIEW_OFF = "bg-transparent text-text-dim hover:text-text";

/* Sticks while its pull requests scroll under it, so it needs a fill of its
   own, and one that reads as a band rather than as one more row. */
const GROUP =
  "sticky top-0 z-[2] flex h-15 items-center gap-4 bg-surface-alt px-6 border-b border-b-border-soft " +
  "text-small font-semibold text-text";

/* One line each, on the columns history uses: what it is, where it comes
   from, how it stands, who and when. The middle two give way first when the
   window narrows. */
const ROW =
  "relative grid h-17 grid-cols-[20px_48px_minmax(0,1fr)_128px_132px] items-center gap-x-5 px-6 cursor-pointer " +
  "@min-[900px]:grid-cols-[20px_48px_minmax(0,1.8fr)_minmax(0,1fr)_128px_112px_132px]";
const WIDE_ONLY = "hidden @min-[900px]:block";
const CURSOR = "bg-select";
const NUMBER = "text-right font-mono text-small text-text-faint";

const STACK_HEAD = "mt-3 flex h-14 items-center gap-5 px-6 text-small text-text-faint";

/* Checks decide whether a merge is safe, so they lead the row. */
const CHECK_ICON = {
  passing: { tip: "Checks passed", color: "text-added", path: "M8 12.5l2.5 2.5L16 9.5" },
  failing: { tip: "Checks failing", color: "text-removed", path: "M9 9l6 6M15 9l-6 6" },
  pending: { tip: "Checks running", color: "text-modified", path: "M12 8v4l2.5 1.5" },
  none: { tip: "No checks", color: "text-text-faint", path: "" },
} as const;

const REVIEW = {
  APPROVED: ["Approved", "bg-added-bg text-added"],
  CHANGES_REQUESTED: ["Changes requested", "bg-removed-bg text-removed"],
  REVIEW_REQUIRED: ["Needs review", "text-text-faint"],
} as const;

/** How it stands with its reviewers. A draft has not asked them yet. Only an
 *  answer gets a fill: "needs review" is most of any list, and a column of
 *  pills saying so would bury the two that say something. */
function Standing({ pr }: { pr: PullRequest }) {
  const [label, look] = pr.isDraft
    ? (["Draft", "border border-border text-text-dim"] as const)
    : pr.reviewDecision
      ? REVIEW[pr.reviewDecision]
      : (["", ""] as const);
  if (!label) return <span />;
  const pill = look !== REVIEW.REVIEW_REQUIRED[1];
  return (
    <span className="flex min-w-0">
      <span className={`truncate text-micro leading-[18px] ${pill ? "rounded-full px-4" : ""} ${look}`}>{label}</span>
    </span>
  );
}

/** A row's check mark, and the link to the one above it in a stack. Dotted for a
 *  run that only looks like a stack.
 *
 *  One drawing, so the link shares the mark's own axis: as separate boxes the
 *  two round to different pixels on a scaled display. The link is drawn whole
 *  by the lower row, which paints over the fill of the one above, as two halves
 *  would show where they meet. It stops short of both marks. */
function ChecksIcon({ state, above }: { state: keyof typeof CHECK_ICON; above: Block["kind"] | null }) {
  const { color, path } = CHECK_ICON[state];
  return (
    <svg width="16" height="34" viewBox="0 0 24 51" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" className="overflow-visible" aria-hidden>
      {above === "stack" && <path className="text-text-faint" d="M12 -9V9" />}
      {above === "chain" && (
        <path className="text-text-faint" strokeWidth="2.5" d="M12 -8.25v0M12 -2.75v0M12 2.75v0M12 8.25v0" />
      )}
      <g className={color} transform="translate(0 13.5)">
        <circle cx="12" cy="12" r="9" strokeDasharray={state === "none" ? "3 3" : undefined} />
        {path && <path d={path} />}
      </g>
    </svg>
  );
}

function StackIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3l9 5-9 5-9-5z" />
      <path d="M3 12.5l9 5 9-5M3 17l9 5 9-5" />
    </svg>
  );
}

/** In a stack the branch under it is on the next row, so only the bottom one
 *  has a base worth naming. */
const showsBase = ({ pr, block }: Row) => block === null || block.pulls[0] === pr;

const count = (n: number) => `${n} pull ${n === 1 ? "request" : "requests"}`;

/** Its name, then the rest of the sentence. */
function describeBlock({ kind, stack, base, size, pulls }: Block): [string, string] {
  if (kind === "stack") {
    const shown = pulls.length < size ? `, ${pulls.length} open here` : "";
    return [`Stack #${stack}`, `: ${count(size)} into ${base}${shown}`];
  }
  if (stack !== null) return [count(size), ` on top of stack #${stack}, not in it yet`];
  return [count(size), ` built on each other, into ${base}, not stacked yet`];
}

const stackLabel = ({ stack, size }: Block) =>
  stack !== null ? `Add to stack #${stack}` : `Stack these ${size}`;

/** Every open pull request in every repository on the shelf.
 *
 *  Read through each repository's folder with the GitHub CLI, so it covers
 *  repositories without a tab open, and a repository that is not on GitHub
 *  simply has nothing to list. */
export function PullRequests({ repos, keyboardActive, perform, onMenu, onConfirm, onBrowse }: Props) {
  const queryClient = useQueryClient();
  const { keymap } = useSettings();
  const tip = useTip();
  const [filter, setFilter] = useState("");
  const [view, setView] = useState<PullView>("all");
  const [cursor, setCursor] = useState(0);

  // ponytail: one gh call per repository, every time the tab opens. Cached for a
  // minute; a shelf of hundreds would want gh search instead.
  // Asked first, so a missing or signed-out gh is said once, not as one error
  // per repository.
  const status = useQuery({ queryKey: ["gh-status"], queryFn: api.ghStatus, staleTime: 60_000 });
  const setup = status.data && ghSetup(status.data);
  const ready = setup?.kind === "ready";

  const results = useQueries({
    queries: repos.map((repo) => ({
      enabled: ready,
      queryKey: ["pulls", repo.path],
      queryFn: () => listPulls(repo.path),
      staleTime: 60_000,
      retry: false,
    })),
  });

  const loading = status.isPending || results.some((r) => r.isLoading);
  // A repository with no GitHub remote, or one whose folder has gone, is not a
  // pull request problem worth shouting about.
  const failed = results
    .map((r, i) => ({ repo: repos[i]!, error: r.error }))
    .filter((r) => r.error && !/no git remotes|known GitHub host|not a git repository|no longer exists/i.test(String(r.error)));

  const all = useMemo<Row[]>(
    () =>
      results.flatMap((r, i) =>
        arrange(r.data?.pulls ?? [])
          .map(({ pr, block }) => ({ repo: repos[i]!, pr, block })),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [results.map((r) => r.dataUpdatedAt).join(), repos],
  );

  const showing = PULL_VIEWS.find((option) => option.id === view)!;
  const rows = useMemo(
    () =>
      all.filter(
        ({ repo, pr, block }) =>
          showing.holds(pr, block) &&
          (matchesFilter(pr.title, filter) ||
            matchesFilter(`#${pr.number}`, filter) ||
            matchesFilter(displayName(repo), filter) ||
            matchesFilter(pr.headRefName, filter) ||
            matchesFilter(pr.author?.login ?? "", filter)),
      ),
    [all, showing, filter],
  );

  const show = (next: PullView) => {
    setView(next);
    setCursor(0);
  };

  useEffect(() => {
    setCursor((at) => Math.min(at, Math.max(rows.length - 1, 0)));
  }, [rows.length]);

  const selected = rows[cursor];

  useEffect(() => {
    if (!selected) return;
    rowElement(selected)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const move = (delta: number) => setCursor((at) => Math.min(Math.max(at + delta, 0), Math.max(rows.length - 1, 0)));

  /** Run against GitHub, then re-read that repository's list. */
  const run = async (label: string, row: Row, action: () => Promise<unknown>) => {
    await perform(label, action);
    await queryClient.invalidateQueries({ queryKey: ["pulls", row.repo.path] });
  };

  /** Look something up before asking. Only a failure is worth a toast. */
  const lookUp = async <T,>(label: string, read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch (error) {
      await perform(label, () => Promise.reject(error));
      return null;
    }
  };

  const name = (row: Row) => `#${row.pr.number} in ${displayName(row.repo)}`;

  const checkout = (row: Row) =>
    void run(`Check out ${name(row)}`, row, () => pullActions.checkout(row.repo.path, row.pr.number));

  const approve = (row: Row) =>
    void run(`Approve ${name(row)}`, row, () => pullActions.approve(row.repo.path, row.pr.number));

  const toggleDraft = (row: Row) =>
    row.pr.isDraft
      ? void run(`Mark ${name(row)} ready`, row, () => pullActions.ready(row.repo.path, row.pr.number))
      : void run(`Turn ${name(row)} back into a draft`, row, () => pullActions.draft(row.repo.path, row.pr.number));

  /** Merging one in a stack lands everything under it too, so it says which. */
  const mergeStack = async (row: Row, method: MergeMethod) => {
    const landing = await lookUp(`Read the stack under ${name(row)}`, () => landsWith(row.repo.path, row.pr.number));
    if (!landing) return;

    const many = landing.length > 1;
    const how = { squash: "squashed into a commit", merge: "with a merge commit", rebase: "rebased" }[method];
    onConfirm({
      title: many ? `Merge ${landing.length} pull requests` : `Merge ${name(row)}`,
      message:
        `Into ${row.pr.stack!.base}, each ${how}${many ? ", all or none" : ""}:\n\n` +
        landing.map((pr) => `#${pr.number}  ${pr.title}${pr.isDraft ? " (draft)" : ""}`).join("\n") +
        (landing.some((pr) => pr.isDraft) ? "\n\nGitHub will refuse while one of them is a draft." : ""),
      confirmLabel: many ? `Merge ${landing.length}` : "Merge",
      onConfirm: () =>
        void run(`Merge ${name(row)}${many ? ` and ${landing.length - 1} below it` : ""}`, row, () =>
          mergeStacked(row.repo.path, row.pr.number, method),
        ),
    });
  };

  const stackThese = (row: Row, block: Block) =>
    void run(
      block.stack === null ? `Stack ${block.size} pull requests` : `Add ${block.size} to stack #${block.stack}`,
      row,
      () => stackPulls(row.repo.path, block.pulls.map((pr) => pr.number), block.stack),
    );

  const takeApart = (row: Row, stack: number) =>
    onConfirm({
      title: `Unstack #${stack}`,
      message:
        "The pull requests stay open and keep the branches they target. They stop being checked against the bottom of the stack, and merge one at a time.",
      confirmLabel: "Unstack",
      onConfirm: () => void run(`Unstack #${stack} in ${displayName(row.repo)}`, row, () => unstack(row.repo.path, stack)),
    });

  const stackOnTop = async (row: Row) => {
    const branches = await lookUp(`Read the branches of ${displayName(row.repo)}`, () => freeBranches(row.repo.path));
    if (!branches) return;

    onConfirm({
      title: `Stack on ${name(row)}`,
      message: `Opens a pull request into ${row.pr.headRefName} and stacks it on this one.`,
      fields: [
        {
          key: "head",
          label: "Branch",
          placeholder: "feature/next",
          options: branches.map((value) => ({ value })),
          describe: (value) =>
            value.trim() && !branches.includes(value.trim()) ? "Not among the branches on GitHub. Push it first." : undefined,
        },
        { key: "title", label: "Title", placeholder: "What it does" },
      ],
      checkboxes: [{ key: "draft", label: "Open as a draft", value: false }],
      confirmLabel: "Open and stack",
      onConfirm: ({ head, title, draft }) =>
        void run(`Stack ${head} on ${name(row)}`, row, () =>
          stackBranch(row.repo.path, row.pr, row.block, { head: head!, title: title!, draft: draft === "true" }),
        ),
    });
  };

  const stackEntries = (row: Row): MenuEntry[] => {
    const { block, pr } = row;
    return [
      { label: "Stack a branch on this…", disabled: cannotStackOn(pr, block) !== null, onClick: () => void stackOnTop(row) },
      ...(block?.kind === "chain" ? [{ label: stackLabel(block), onClick: () => stackThese(row, block) }] : []),
      ...(pr.stack ? [{ label: `Unstack #${pr.stack.number}…`, onClick: () => takeApart(row, pr.stack!.number) }] : []),
    ];
  };

  const merge = (row: Row, method: MergeMethod) =>
    row.pr.stack ? void mergeStack(row, method) : void run(`Merge ${name(row)}`, row, () => pullActions.merge(row.repo.path, row.pr.number, method));

  const close = (row: Row) =>
    onConfirm({
      title: `Close ${name(row)}`,
      message: `${row.pr.title}\n\nCloses it without merging. It can be reopened on GitHub.`,
      confirmLabel: "Close",
      danger: true,
      onConfirm: () => void run(`Close ${name(row)}`, row, () => pullActions.close(row.repo.path, row.pr.number)),
    });

  const mergeEntries = (row: Row): MenuEntry[] => {
    // In a stack each one asks first, naming what else it lands.
    const more = row.pr.stack ? "…" : "";
    return [
      { label: `Squash and merge${more}`, onClick: () => merge(row, "squash"), disabled: row.pr.isDraft },
      { label: `Create a merge commit${more}`, onClick: () => merge(row, "merge"), disabled: row.pr.isDraft },
      { label: `Rebase and merge${more}`, onClick: () => merge(row, "rebase"), disabled: row.pr.isDraft },
    ];
  };

  const menuEntries = (row: Row): MenuEntry[] => [
    { label: "Open on GitHub", hint: shortcutLabel(keymap["pulls.open"]), onClick: () => onBrowse(row.pr.url) },
    { label: "Check out", hint: shortcutLabel(keymap["pulls.checkout"]), onClick: () => checkout(row) },
    "separator",
    ...mergeEntries(row),
    "separator",
    ...stackEntries(row),
    "separator",
    { label: "Approve", hint: shortcutLabel(keymap["pulls.approve"]), onClick: () => approve(row) },
    {
      label: row.pr.isDraft ? "Mark ready for review" : "Convert to draft",
      hint: shortcutLabel(keymap["pulls.draft"]),
      onClick: () => toggleDraft(row),
    },
    "separator",
    { label: "Close…", hint: shortcutLabel(keymap["pulls.close"]), danger: true, onClick: () => close(row) },
  ];

  /** Under the row the cursor is on, for menus raised by a key. */
  const anchor = (row: Row): [number, number] => {
    const box = rowElement(row)?.getBoundingClientRect();
    return box ? [box.right - 240, box.bottom] : [window.innerWidth / 2 - 100, 120];
  };

  useCommands(
    {
      "pulls.next": () => move(1),
      "pulls.previous": () => move(-1),
      "pulls.open": () => selected && onBrowse(selected.pr.url),
      "pulls.checkout": () => selected && checkout(selected),
      "pulls.merge": () => selected && onMenu(...anchor(selected), mergeEntries(selected)),
      "pulls.stack": () => selected && onMenu(...anchor(selected), stackEntries(selected)),
      "pulls.view": () =>
        show(PULL_VIEWS[(PULL_VIEWS.indexOf(showing) + 1) % PULL_VIEWS.length]!.id),
      "pulls.approve": () => selected && approve(selected),
      "pulls.draft": () => selected && toggleDraft(selected),
      "pulls.close": () => selected && close(selected),
    },
    keyboardActive,
  );

  const total = results.reduce((sum, r) => sum + (r.data?.total ?? 0), 0);
  /** Every open one in a repository, where that is more than were read. */
  const unread = (repo: Bookmark) => {
    const data = results[repos.indexOf(repo)]?.data;
    return data && data.total > data.pulls.length ? data.total : null;
  };

  return (
    <div className={FRAME}>
      <header className={BAR}>
        <div className="flex items-baseline gap-4">
          <h1 className="m-0 text-lead font-semibold tracking-[-0.01em]">Pull requests</h1>
          {total > 0 && <span className="font-mono text-small text-text-faint">{total.toLocaleString()}</span>}
          {loading && <span className="text-small text-text-faint">Reading…</span>}
        </div>

        {ready && (
          <div className="flex flex-none gap-1 rounded-sm bg-chrome-alt p-[3px]" role="group" aria-label="Which to show">
            {PULL_VIEWS.map((option) => (
              <button
                key={option.id}
                className={`${VIEW} ${option.id === view ? VIEW_ON : VIEW_OFF}`}
                aria-pressed={option.id === view}
                {...tip(option.label, "pulls.view")}
                onClick={() => show(option.id)}
              >
                {option.label}
                {/* The heading has the count of everything. */}
                {option.id !== "all" && (
                  <span className="font-mono text-micro text-text-faint">
                    {all.filter(({ pr, block }) => option.holds(pr, block)).length}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        <div className="ml-auto flex items-center gap-4">
          {ready && (
            <FilterInput
              className="w-[220px]"
              value={filter}
              onChange={setFilter}
              name="pulls"
              placeholder="Filter pull requests"
              matches={rows.length}
            />
          )}
          <button
            className="btn"
            {...tip("Ask GitHub again", "app.refresh")}
            onClick={() => {
              void queryClient.invalidateQueries({ queryKey: ["gh-status"] });
              void queryClient.invalidateQueries({ queryKey: ["pulls"] });
            }}
          >
            Refresh
          </button>
        </div>
      </header>

      {status.isError && (
        <p className={`${NOTE} bg-removed-bg text-removed`}>Could not check the GitHub CLI: {String(status.error)}</p>
      )}
      {failed.map(({ repo, error }) => (
        <p key={repo.path} className={`${NOTE} bg-removed-bg text-removed`}>
          {displayName(repo)}: {String(error)}
        </p>
      ))}

      {setup && setup.kind !== "ready" && (
        <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-8">
          <GhSetupPanel
            setup={setup}
            checking={status.isFetching}
            onCheck={() => void status.refetch()}
            onBrowse={onBrowse}
          />
        </div>
      )}

      {ready && (
        <ul className={LIST}>
          {rows.map((row, index) => {
            const { repo, pr, block } = row;
            const before = rows[index - 1];
            const firstOfRepo = before?.repo !== repo;
            const firstOfBlock = block !== null && before?.block !== block;
            const here = index === cursor;

            return (
              <li key={`${repo.path} ${pr.url}`} className="contents">
                {firstOfRepo && (
                  <div className={GROUP}>
                    {displayName(repo)}
                    <span className="text-micro font-normal text-text-faint tabular-nums">
                      {rows.filter((r) => r.repo === repo).length}
                      {unread(repo) !== null && ` of ${unread(repo)!.toLocaleString()}, the newest`}
                    </span>
                  </div>
                )}
                {firstOfBlock && <StackHead block={block} onStack={() => stackThese(row, block)} />}
                {/* A gap where a stack ends, or the next one reads as part of it. */}
                {!block && !firstOfRepo && before?.block && <div className="h-4" />}
                <div
                  data-repo={repo.path}
                  data-pull={pr.url}
                  className={`${ROW} ${here ? CURSOR : ""}`}
                  onMouseEnter={() => setCursor(index)}
                  onClick={() => onBrowse(pr.url)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onMenu(e.clientX, e.clientY, menuEntries(row));
                  }}
                >
                  <span className="flex justify-center" {...tip(CHECK_ICON[pr.checks].tip)}>
                    <ChecksIcon state={pr.checks} above={block && before?.block === block ? block.kind : null} />
                  </span>

                  <span className={NUMBER}>#{pr.number}</span>

                  <span
                    className={`truncate ${pr.isDraft ? "text-text-dim" : "text-text"}`}
                    {...tip(pr.title, "pulls.open", `${pr.headRefName} into ${pr.baseRefName}`)}
                  >
                    {pr.title}
                  </span>

                  <span className={`${WIDE_ONLY} truncate font-mono text-micro text-text-faint`}>
                    {pr.headRefName}
                    {showsBase(row) && ` → ${pr.baseRefName}`}
                  </span>

                  <Standing pr={pr} />

                  <span className={`${WIDE_ONLY} truncate text-small text-text-dim`}>{pr.author?.login ?? "ghost"}</span>

                  <span className={`text-right text-small whitespace-nowrap text-text-faint ${here ? "invisible" : ""}`}>
                    {relativeTime(Date.parse(pr.updatedAt) / 1000)}
                  </span>

                  {/* Only on the row in front, and in the date's place: rows of
                      identical buttons were the loudest thing on the screen,
                      and a column kept empty for them the next worst. */}
                  <span
                    className={`absolute inset-y-0 right-6 flex items-center gap-2 ${here ? "" : "invisible"}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      className="btn btn-small flex h-12 items-center px-3 [&_svg]:size-7"
                      aria-label="Check out"
                      {...tip("Check out", "pulls.checkout")}
                      onClick={() => checkout(row)}
                    >
                      <IconBranch />
                    </button>
                    <button
                      className={`btn-small flex h-12 items-center gap-2 disabled:cursor-default disabled:opacity-40 [&_svg]:size-5 ${
                        isReady(pr, block) ? "btn-primary" : "btn"
                      }`}
                      disabled={pr.isDraft}
                      {...tip("Merge", "pulls.merge", pr.isDraft ? "A draft cannot be merged" : undefined)}
                      onClick={(e) => onMenu(e.clientX, e.clientY, mergeEntries(row))}
                    >
                      Merge <IconCaret />
                    </button>
                    <button
                      className="btn btn-small h-12 px-3"
                      aria-label="More actions"
                      {...tip("More")}
                      onClick={(e) => onMenu(e.clientX, e.clientY, menuEntries(row))}
                    >
                      ⋯
                    </button>
                  </span>
                </div>
              </li>
            );
          })}

          {!loading && rows.length === 0 && (
            <li className="pane-empty py-12">
              {filter
                ? `Nothing matches “${filter}”.`
                : repos.length === 0
                  ? "No repositories on the shelf yet."
                  : showing.empty}
            </li>
          )}
        </ul>
      )}

      {setup?.kind === "ready" && (
        <footer className="flex-none border-t border-t-border-soft px-6 py-3">
          <GhStatusLine setup={setup} />
        </footer>
      )}
    </div>
  );
}

/** Over a stack's first row, with its icon on the column the lane runs down. */
function StackHead({ block, onStack }: { block: Block; onStack: () => void }) {
  const [name, rest] = describeBlock(block);
  return (
    <div className={STACK_HEAD} data-stack={block.stack ?? undefined}>
      <span className={`flex w-10 flex-none justify-center ${block.kind === "stack" ? "text-accent" : ""}`}>
        <StackIcon />
      </span>
      <span className="truncate">
        <span className="font-medium text-text-dim">{name}</span>
        {rest}
      </span>
      {block.kind === "chain" && (
        <button className="btn btn-small" onClick={onStack}>
          {stackLabel(block)}
        </button>
      )}
    </div>
  );
}
