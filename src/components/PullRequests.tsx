import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { displayName, type Bookmark } from "../lib/library";
import { api } from "../lib/api";
import { ghSetup, listPulls, pullActions, type MergeMethod, type PullRequest } from "../lib/pulls";
import { GhSetupPanel, GhStatusLine } from "./GhSetup";
import { shortcutLabel } from "../lib/shortcutLabel";
import { useCommands } from "../lib/useCommands";
import { useSettings } from "../lib/settings";
import { relativeTime } from "./CommitDetail";
import type { DialogSpec } from "./Dialog";
import type { MenuEntry } from "./ContextMenu";
import { FilterInput, matchesFilter } from "./FilterInput";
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
}

const FRAME = "flex min-h-0 flex-1 flex-col bg-surface outline-none";
const COLUMN = "mx-auto flex min-h-0 w-full max-w-[1040px] flex-1 flex-col px-8 pt-10";
const LIST = "mt-5 mb-0 min-h-0 flex-1 list-none overflow-y-auto p-0 pb-8";

/* The sidebar's section heading, so a repository reads as a section here too. */
const GROUP =
  "sticky top-0 z-[1] flex items-center gap-3 bg-surface pt-5 pb-2 border-b border-b-border " +
  "uppercase tracking-[0.09em] text-micro font-semibold text-text-dim";

const ROW =
  "grid grid-cols-[18px_56px_minmax(0,1fr)_140px_128px_auto] items-center gap-x-3 " +
  "px-3 py-[9px] border-b border-b-border-soft cursor-pointer";
const CURSOR = "bg-surface-alt shadow-[inset_0_0_0_1px_var(--color-accent)]";
const NUMBER = "text-right font-mono text-small text-text-faint";
const TITLE = "truncate";
const META = "truncate font-mono text-micro text-text-faint";
const DRAFT = "mr-2 rounded-sm bg-border-soft px-[6px] py-px align-[1px] text-micro text-text-dim";

/* Checks decide whether a merge is safe, so they lead the row. */
const CHECK_ICON = {
  passing: { tip: "Checks passed", color: "text-added", path: "M8 12.5l2.5 2.5L16 9.5" },
  failing: { tip: "Checks failing", color: "text-removed", path: "M9 9l6 6M15 9l-6 6" },
  pending: { tip: "Checks running", color: "text-modified", path: "M12 8v4l2.5 1.5" },
  none: { tip: "No checks", color: "text-text-faint", path: "" },
} as const;

const REVIEW = {
  APPROVED: ["Approved", "text-added"],
  CHANGES_REQUESTED: ["Changes requested", "text-removed"],
  REVIEW_REQUIRED: ["Needs review", "text-text-faint"],
} as const;

function ChecksIcon({ state }: { state: keyof typeof CHECK_ICON }) {
  const { color, path } = CHECK_ICON[state];
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" className={color} aria-hidden>
      <circle cx="12" cy="12" r="9" strokeDasharray={state === "none" ? "3 3" : undefined} />
      {path && <path d={path} />}
    </svg>
  );
}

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

  const rows = useMemo<Row[]>(
    () =>
      results.flatMap((r, i) =>
        (r.data?.pulls ?? [])
          .map((pr) => ({ repo: repos[i]!, pr }))
          .filter(
            ({ repo, pr }) =>
              matchesFilter(pr.title, filter) ||
              matchesFilter(displayName(repo), filter) ||
              matchesFilter(pr.headRefName, filter) ||
              matchesFilter(pr.author?.login ?? "", filter),
          ),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [results.map((r) => r.dataUpdatedAt).join(), repos, filter],
  );

  useEffect(() => {
    setCursor((at) => Math.min(at, Math.max(rows.length - 1, 0)));
  }, [rows.length]);

  const selected = rows[cursor];

  useEffect(() => {
    if (!selected) return;
    document.querySelector(`[data-pull="${CSS.escape(selected.pr.url)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const move = (delta: number) => setCursor((at) => Math.min(Math.max(at + delta, 0), Math.max(rows.length - 1, 0)));

  /** Run against GitHub, then re-read that repository's list. */
  const run = async (label: string, row: Row, action: () => Promise<unknown>) => {
    await perform(label, action);
    await queryClient.invalidateQueries({ queryKey: ["pulls", row.repo.path] });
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

  const merge = (row: Row, method: MergeMethod) =>
    void run(`Merge ${name(row)}`, row, () => pullActions.merge(row.repo.path, row.pr.number, method));

  const close = (row: Row) =>
    onConfirm({
      title: `Close ${name(row)}`,
      message: `${row.pr.title}\n\nCloses it without merging. It can be reopened on GitHub.`,
      confirmLabel: "Close",
      danger: true,
      onConfirm: () => void run(`Close ${name(row)}`, row, () => pullActions.close(row.repo.path, row.pr.number)),
    });

  const mergeEntries = (row: Row): MenuEntry[] => [
    { label: "Squash and merge", onClick: () => merge(row, "squash"), disabled: row.pr.isDraft },
    { label: "Create a merge commit", onClick: () => merge(row, "merge"), disabled: row.pr.isDraft },
    { label: "Rebase and merge", onClick: () => merge(row, "rebase"), disabled: row.pr.isDraft },
  ];

  const menuEntries = (row: Row): MenuEntry[] => [
    { label: "Open on GitHub", hint: shortcutLabel(keymap["pulls.open"]), onClick: () => onBrowse(row.pr.url) },
    { label: "Check out", hint: shortcutLabel(keymap["pulls.checkout"]), onClick: () => checkout(row) },
    "separator",
    ...mergeEntries(row),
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
    const box = document.querySelector(`[data-pull="${CSS.escape(row.pr.url)}"]`)?.getBoundingClientRect();
    return box ? [box.right - 240, box.bottom] : [window.innerWidth / 2 - 100, 120];
  };

  useCommands(
    {
      "pulls.next": () => move(1),
      "pulls.previous": () => move(-1),
      "pulls.open": () => selected && onBrowse(selected.pr.url),
      "pulls.checkout": () => selected && checkout(selected),
      "pulls.merge": () => selected && onMenu(...anchor(selected), mergeEntries(selected)),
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
      <div className={COLUMN}>
        <header className="flex flex-none items-baseline gap-4">
          <h1 className="m-0 text-[17px] font-semibold tracking-[0.01em]">Pull requests</h1>
          {total > 0 && <span className="font-mono text-small text-text-faint">{total.toLocaleString()}</span>}
          {loading && <span className="text-small text-text-faint">Reading…</span>}

          <div className="ml-auto flex items-center gap-3">
            <div className={`w-64 ${ready ? "" : "invisible"}`}>
              <FilterInput
                value={filter}
                onChange={setFilter}
                name="pulls"
                placeholder="Filter pull requests"
                matches={rows.length}
              />
            </div>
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

        {setup?.kind === "ready" && <GhStatusLine setup={setup} />}
        {status.isError && (
          <p className="mt-3 mb-0 text-small text-removed">Could not check the GitHub CLI: {String(status.error)}</p>
        )}
        {setup && setup.kind !== "ready" && (
          <GhSetupPanel
            setup={setup}
            checking={status.isFetching}
            onCheck={() => void status.refetch()}
            onBrowse={onBrowse}
          />
        )}

        {failed.map(({ repo, error }) => (
          <p key={repo.path} className="mt-3 mb-0 text-small text-removed">
            {displayName(repo)}: {String(error)}
          </p>
        ))}

        {ready && <ul className={LIST}>
          {rows.map((row, index) => {
            const { repo, pr } = row;
            const checks = pr.checks;
            const review = pr.reviewDecision ? REVIEW[pr.reviewDecision] : null;
            const firstOfRepo = index === 0 || rows[index - 1]!.repo !== repo;
            const count = firstOfRepo ? rows.filter((r) => r.repo === repo).length : 0;
            const here = index === cursor;
            // Approved, green and not a draft: the merge is the obvious next step.
            const ready = !pr.isDraft && checks !== "failing" && checks !== "pending" && pr.reviewDecision === "APPROVED";

            return (
              <li key={pr.url} className="contents">
                {firstOfRepo && (
                  <div className={GROUP}>
                    {displayName(repo)}
                    <span className="font-mono font-normal normal-case tracking-normal text-text-faint">
                      {count}
                      {unread(repo) !== null && ` of ${unread(repo)!.toLocaleString()}, the newest`}
                    </span>
                  </div>
                )}
                <div
                  data-pull={pr.url}
                  className={`${ROW} ${here ? CURSOR : "hover:bg-surface-alt"}`}
                  onMouseEnter={() => setCursor(index)}
                  onClick={() => onBrowse(pr.url)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onMenu(e.clientX, e.clientY, menuEntries(row));
                  }}
                >
                  <span className="flex" {...tip(CHECK_ICON[checks].tip)}>
                    <ChecksIcon state={checks} />
                  </span>

                  <span className={NUMBER}>#{pr.number}</span>

                  <span className="grid min-w-0 gap-[3px]" {...tip("Open on GitHub", "pulls.open")}>
                    <span className={`${TITLE} ${pr.isDraft ? "text-text-dim" : "text-text"}`}>
                      {pr.isDraft && <span className={DRAFT}>Draft</span>}
                      {pr.title}
                    </span>
                    <span className={META}>
                      {pr.headRefName} <span className="text-text-faint/60">→</span> {pr.baseRefName}
                    </span>
                  </span>

                  <span className={`truncate text-small ${review ? review[1] : "text-text-faint"}`}>
                    {review ? review[0] : ""}
                  </span>

                  <span className="grid min-w-0 justify-items-end gap-[3px] text-right">
                    <span className="max-w-full truncate text-small text-text-dim">{pr.author?.login ?? "ghost"}</span>
                    <span className="text-micro text-text-faint">{relativeTime(Date.parse(pr.updatedAt) / 1000)}</span>
                  </span>

                  {/* Only on the row in front: six rows of identical buttons
                      were the loudest thing on the screen. The space stays
                      reserved, so moving the cursor never shifts a column. */}
                  <span
                    className={`flex items-center gap-2 ${here ? "" : "invisible"}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button className="btn btn-small" {...tip("Check out", "pulls.checkout")} onClick={() => checkout(row)}>
                      Check out
                    </button>
                    <button
                      className={`btn-small disabled:cursor-default disabled:opacity-40 ${ready ? "btn-primary" : "btn"}`}
                      disabled={pr.isDraft}
                      {...tip("Merge", "pulls.merge", pr.isDraft ? "A draft cannot be merged" : undefined)}
                      onClick={(e) => onMenu(e.clientX, e.clientY, mergeEntries(row))}
                    >
                      Merge ▾
                    </button>
                    <button
                      className="btn btn-small px-2"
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
            <li className="py-6 text-text-faint">
              {filter ? `Nothing matches “${filter}”.` : repos.length === 0 ? "No repositories on the shelf yet." : "No open pull requests."}
            </li>
          )}
        </ul>}
      </div>
    </div>
  );
}
