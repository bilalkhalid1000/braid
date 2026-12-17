import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";

import { api, type BisectStatus, type Commit, type HistoryScope, type RemoteGroup } from "../lib/api";
import { buildGraph, type GraphRow } from "../lib/graph";
import { refChips } from "../lib/refChips";
import { CommitGraph, LANE_WIDTH, laneColor } from "./CommitGraph";
import { Splitter, usePaneSize } from "./Splitter";
import { CommitDetail, type CommitDetailHandle } from "./CommitDetail";
import { useCommands } from "../lib/useCommands";
import { useCopy } from "../lib/useCopy";
import { CopyHash } from "./CopyHash";
import { useTip } from "./Tip";
import { useSettings } from "../lib/settings";
import { useSettled } from "../lib/useSettled";

const ROW_HEIGHT = 28;

/* Three tracks, in order: the scope bar, the column headings, then the rows.
   Only the last absorbs what is left. */
const TABLE = "grid grid-rows-[auto_auto_minmax(0,1fr)] min-h-0 outline-none";

const COLUMNS =
  "grid grid-cols-[auto_4px_minmax(0,1fr)_88px_132px_76px] items-center gap-6 pr-6";

/* Right-aligned and in figures of one width, so "3 h ago" and "yesterday"
   and "2026-09-05" sit in a column that can be scanned rather than read. */
const DATE = "text-right text-small text-text-dim tabular-nums whitespace-nowrap";

const HEAD =
  COLUMNS + " h-13 pl-6 border-b border-b-border-soft text-small text-text-faint";

/* `group` so the graph's casing can follow the row it is drawn on. Absolutely
   placed, because the list is virtualized. */
const ROW =
  "group " + COLUMNS + " absolute top-0 left-0 w-full pl-6 cursor-default";

const DETAIL =
  "relative grid grid-rows-[minmax(0,1fr)] min-h-0 overflow-hidden bg-surface";

/** Enough for a trunk and a couple of branches; the rest is a drag away. */
const DEFAULT_GRAPH_WIDTH = 130;

/** How far down the walk goes looking for HEAD before giving up. */
const REVEAL_PAGES = 10;

interface Props {
  repoId: string;
  headOid: string | null;
  /** So `origin/login` can be told from a local branch with a slash in it. */
  remotes?: RemoteGroup[];
  /** False while a sidebar panel holds the keyboard. */
  keyboardActive: boolean;
  /** A commit to select when it arrives — set by a search result or a click
   *  on a branch. */
  focusOid?: string | null;
  /** The commit was selected. The owner clears its request here, so the same
   *  one can be asked for again and a later page load does not re-select it. */
  onFocused?: () => void;
  /** Right-click on a commit. The menu itself belongs to the app, which is
   *  what knows how to run the things on it. */
  onCommitMenu: (commit: Commit, at: { x: number; y: number }) => void;
  /** Right-click on a file of the selected commit. */
  onFileMenu?: (path: string, at: { x: number; y: number }) => void;
  /** Marks to draw while a bisect runs. */
  bisect?: BisectStatus;
  /** B on a commit: the bisect choices for it, under its row. */
  onBisectMenu?: (commit: Commit, at: { x: number; y: number }) => void;
  /** Only the commits that touched this file, when set. */
  path?: string | null;
  onClearPath?: () => void;
}

/** Commit history.
 *
 *  Read one page at a time and rendered through a virtualizer, so opening a
 *  repository with 200k commits costs the same as one with 20. */
export function HistoryView({
  repoId,
  headOid,
  remotes,
  keyboardActive,
  focusOid,
  onFocused,
  onCommitMenu,
  onFileMenu,
  bisect,
  onBisectMenu,
  path,
  onClearPath,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<Commit | null>(null);
  /** The commit whose detail is fetched: the selection, once it has rested. */
  const shown = useSettled(selected, 120);
  const detailRef = useRef<CommitDetailHandle>(null);
  /** Which half of this view the keyboard is driving: the commits, or the files
   *  of the one selected. Two lists on screen, one cursor between them. */
  const [pane, setPane] = useState<"commits" | "files">("commits");
  const [tableHeight, setTableHeight] = usePaneSize("history-table", 420);
  const [graphWidth, setGraphWidth] = usePaneSize("history-graph", DEFAULT_GRAPH_WIDTH);
  const { settings, update } = useSettings();
  const pageSize = settings.historyPageSize;
  const scope = settings.historyScope;

  const log = useInfiniteQuery({
    // The scope is part of the key: changing it is a different walk, not a
    // filter over the one already loaded.
    queryKey: ["log", repoId, pageSize, scope, path ?? null],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.repoLog(repoId, pageParam, pageSize, scope, path ?? null),
    getNextPageParam: (last, pages) =>
      last.hasMore ? pages.length * pageSize : undefined,
    staleTime: Infinity,
    // The whole history is kept while its tab is open, however long the tab
    // sits behind another: returning to it should show it, not read it again.
    // A walk narrowed to one file is a passing look and is let go as usual.
    gcTime: path ? undefined : Infinity,
  });

  const commits = useMemo(
    () => log.data?.pages.flatMap((page) => page.commits) ?? [],
    [log.data],
  );

  // Lane assignment depends on every commit before it, so the whole loaded
  // prefix is laid out at once and reused until another page arrives.
  const graph = useMemo(() => buildGraph(commits), [commits]);

  // How many lanes the column has room for. Lanes past this are clamped onto
  // the last one, which is why the column is draggable: widening it is how you
  // see what was folded into that edge.
  const laneColumns = Math.max(1, Math.floor(graphWidth / LANE_WIDTH));

  const virtualizer = useVirtualizer({
    count: commits.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  const items = virtualizer.getVirtualItems();

  // Fetch the next page as the viewport approaches the end of what is loaded,
  // rather than on a scrollbar-bottom event, so scrolling never stalls.
  useEffect(() => {
    const last = items[items.length - 1];
    if (!last) return;

    if (last.index >= commits.length - 50 && log.hasNextPage && !log.isFetchingNextPage) {
      void log.fetchNextPage();
    }
  }, [items, commits.length, log]);

  const move = (delta: number) => {
    const index = selected ? commits.findIndex((c) => c.oid === selected.oid) : -1;
    const next = commits[Math.min(Math.max(index + delta, 0), commits.length - 1)];
    if (next) {
      setSelected(next);
      virtualizer.scrollToIndex(commits.indexOf(next), { align: "auto" });
    }
  };


  // Reads the next page when a commit asked for is not loaded yet. History
  // reads newest first, so an old commit may be several pages down.
  // ponytail: walks up to REVEAL_PAGES pages, then gives up rather than
  // pulling a whole 200k-commit history for a detached HEAD.
  const walkFurther = () => {
    const pages = log.data?.pages.length ?? 0;
    if (pages < REVEAL_PAGES && log.hasNextPage && !log.isFetchingNextPage) {
      void log.fetchNextPage();
    }
  };

  // A commit asked for from elsewhere, selected once the page holding it has
  // loaded.
  useEffect(() => {
    if (!focusOid) return;

    const at = commits.findIndex((commit) => commit.oid === focusOid);
    if (at === -1) {
      walkFurther();
      return;
    }

    toCommits();
    setSelected(commits[at]!);
    virtualizer.scrollToIndex(at, { align: "center" });
    onFocused?.();
  }, [focusOid, commits, log, virtualizer]);

  // HEAD scrolled into view whenever it moves, so a checkout to a branch far
  // down the list shows where you landed. Selection is left alone: checking
  // out is not choosing a commit to read. Remembered by hash rather than done
  // once, so a later page load does not drag the view back.
  const shownHead = useRef<string | null>(null);
  useEffect(() => {
    if (!headOid || shownHead.current === headOid) return;

    const at = commits.findIndex((commit) => commit.oid === headOid);
    if (at === -1) {
      walkFurther();
      return;
    }

    shownHead.current = headOid;
    virtualizer.scrollToIndex(at, { align: "auto" });
  }, [headOid, commits, log, virtualizer]);

  // The selection is a copy of a row, taken when it was picked. When the
  // history is re-read it is swapped for the fresh one, so the menu offers
  // the branches the commit has now, and dropped when the commit is gone --
  // amended or reset away -- rather than going on describing it.
  //
  // Gone only when the whole history is loaded. Pages are read by offset, so
  // new commits at the top push the last loaded rows onto a page not read
  // yet, and a commit missing from what is loaded may simply be further down.
  useEffect(() => {
    if (!selected || log.isFetching) return;

    const fresh = commits.find((commit) => commit.oid === selected.oid);
    if (fresh) {
      if (fresh !== selected) setSelected(fresh);
    } else if (!log.hasNextPage) {
      setSelected(null);
    }
  }, [commits, selected, log.isFetching, log.hasNextPage]);

  // Picking a different commit puts the keyboard back on the commit list: the
  // file list under it has just been replaced by another commit's.
  useEffect(() => setPane("commits"), [selected?.oid]);

  const toCommits = () => setPane("commits");

  // Stable across renders, so a row whose own props did not change is not
  // re-rendered for a keystroke that moved the cursor elsewhere. The menu
  // callback comes from the app and changes identity with it; a ref keeps
  // the row's prop still while pointing at the latest.
  const menuHandler = useRef(onCommitMenu);
  menuHandler.current = onCommitMenu;
  const selectRow = useCallback((commit: Commit) => {
    setPane("commits");
    setSelected(commit);
  }, []);
  const menuRow = useCallback((commit: Commit, at: { x: number; y: number }) => {
    setPane("commits");
    setSelected(commit);
    menuHandler.current(commit, at);
  }, []);

  const { copy } = useCopy();
  const tip = useTip();

  /** Each marked commit's verdict, for the chip beside its subject. */
  const bisectMarks = useMemo(() => {
    const marks = new Map<string, "bad" | "good" | "skip">();
    if (!bisect?.active) return marks;
    for (const oid of bisect.good) marks.set(oid, "good");
    for (const oid of bisect.skipped) marks.set(oid, "skip");
    if (bisect.bad) marks.set(bisect.bad, "bad");
    return marks;
  }, [bisect]);

  /** Where a menu opens when a key asked for it: under the selected row, by
   *  the subject. */
  const rowAnchor = () => {
    if (!selected) return { x: 320, y: 200 };
    const box = scrollRef.current
      ?.querySelector(`[data-oid="${selected.oid}"]`)
      ?.getBoundingClientRect();
    return box ? { x: box.left + laneColumns * LANE_WIDTH + 48, y: box.bottom } : { x: 320, y: 200 };
  };

  useCommands({
    "history.next": () => (pane === "files" ? detailRef.current?.move(1) : move(1)),
    "history.previous": () =>
      pane === "files" ? detailRef.current?.move(-1) : move(-1),
    "history.top": () => {
      const first = commits[0];
      if (first) {
        toCommits();
        setSelected(first);
        virtualizer.scrollToIndex(0, { align: "start" });
      }
    },
    // Enter descends into the commit's files; an empty commit has nothing to
    // descend into, so it stays put rather than moving the cursor nowhere.
    "history.files": () => {
      if (pane === "files" || !selected) return;
      if ((detailRef.current?.count() ?? 0) === 0) return;

      setPane("files");
      detailRef.current?.move(1);
    },
    // The full hash, not the abbreviation on screen: a short hash is for
    // reading, and pasting one into a command is how you learn it was
    // ambiguous.
    "history.copyHash": () => {
      if (selected) void copy(selected.oid, selected.oid, selected.short);
    },
    "history.back": toCommits,
    // The commit's menu, opened under its row by the subject rather than at
    // the pointer, which is nowhere in particular when a key asked for it.
    "history.menu": () => {
      if (selected) onCommitMenu(selected, rowAnchor());
    },
    "history.bisect": () => {
      if (selected) onBisectMenu?.(selected, rowAnchor());
    },
  }, keyboardActive);

  return (
    <div className="grid min-h-0 flex-1 basis-auto" style={{ gridTemplateRows: `${tableHeight}px 1px minmax(0, 1fr)` }}>
      <div className={TABLE}>
        {/* What is being walked, said out loud. Without it a branch missing
            from the graph looks like a bug in the graph rather than a choice
            about which refs it starts from. */}
        <div className="flex h-18 flex-none items-center gap-4 px-6">
          <select
            className="h-13 rounded-sm border border-border bg-surface px-4 text-small font-medium"
            value={scope}
            aria-label="Which branches to show"
            onChange={(e) => update({ historyScope: e.target.value as HistoryScope })}
          >
            <option value="all">All branches and tags</option>
            <option value="local">Local branches and tags</option>
            <option value="head">Current branch</option>
          </select>

          <span className="text-micro text-text-faint">
            {commits.length}
            {log.hasNextPage ? "+" : ""} commits
          </span>

          {/* The file the walk is narrowed to, with the way back to all of
              them. Followed across renames, which is why an old name can
              appear in a commit's files under this one. */}
          {path && (
            <span className="ml-3 flex items-center gap-3 rounded-full bg-accent-soft px-4 py-[1px] text-small text-accent">
              <span className="font-mono">{path}</span>
              <button
                className="border-0 bg-transparent p-0 text-accent cursor-pointer hover:brightness-125"
                aria-label="Show every commit again"
                onClick={onClearPath}
              >
                ×
              </button>
            </span>
          )}
        </div>

        <header className={HEAD}>
          <span className="flex items-center justify-end overflow-hidden" style={{ width: laneColumns * LANE_WIDTH }}>
            {graph.maxLanes > laneColumns && (
              <span
                className="font-mono text-micro text-text-faint"
                {...tip(`${graph.maxLanes} lanes`, undefined, "Drag the divider to show more")}
              >
                +{graph.maxLanes - laneColumns}
              </span>
            )}
          </span>

          {/* Sits in the header but sizes the whole column: every row's graph
              is drawn to the same width, so dragging here moves them all. */}
          <Splitter
            axis="x"
            value={graphWidth}
            onChange={setGraphWidth}
            min={LANE_WIDTH}
            max={520}
            className="self-stretch"
            wide
          />

          <span>Description</span>
          <span className="text-right">Date</span>
          <span>Author</span>
          <span>Commit</span>
        </header>

        <div className="relative overflow-y-auto bg-surface" ref={scrollRef}>
          <div className="virtual-canvas" style={{ height: virtualizer.getTotalSize() }}>
            {items.map((item) => {
              const commit = commits[item.index];
              const row = graph.rows[item.index];
              if (!commit || !row) return null;

              return (
                <HistoryRow
                  key={item.key}
                  commit={commit}
                  row={row}
                  remotes={remotes}
                  lanes={laneColumns}
                  isHead={commit.oid === headOid}
                  isSelected={commit.oid === selected?.oid}
                  hasCursor={commit.oid === selected?.oid && pane === "commits"}
                  // Said once per run: the same name down forty rows says
                  // nothing the first one did not, and hides where it changes.
                  repeatsAuthor={commits[item.index - 1]?.author === commit.author}
                  bisectMark={bisectMarks.get(commit.oid)}
                  top={item.start}
                  height={item.size}
                  onSelect={selectRow}
                  onMenu={menuRow}
                />
              );
            })}
          </div>

          {commits.length === 0 && (
            <div className="pane-empty">
              {log.isFetching ? "Reading history…" : "No commits yet"}
            </div>
          )}
        </div>
      </div>

      <Splitter
        axis="y"
        value={tableHeight}
        onChange={setTableHeight}
        min={120}
        max={900}
      />

      <div className={DETAIL}>
        {shown ? (
          <CommitDetail
            ref={detailRef}
            repoId={repoId}
            oid={shown.oid}
            focused={pane === "files"}
            onFileMenu={onFileMenu}
            initialPath={path}
          />
        ) : (
          <div className="pane-empty">Select a commit to see what it changed</div>
        )}
      </div>
    </div>
  );
}

interface RowProps {
  commit: Commit;
  row: GraphRow;
  remotes?: RemoteGroup[];
  lanes: number;
  isHead: boolean;
  isSelected: boolean;
  /** Selected, and the keyboard is on the commit list rather than its files. */
  hasCursor: boolean;
  /** The row above has the same author, so this one leaves the name out. */
  repeatsAuthor: boolean;
  bisectMark?: "bad" | "good" | "skip";
  top: number;
  height: number;
  onSelect: (commit: Commit) => void;
  onMenu: (commit: Commit, at: { x: number; y: number }) => void;
}

/** One commit of the history.
 *
 *  Memoized on its props, all of them primitives or objects that live as long
 *  as the page of commits does. Stepping the cursor therefore renders the
 *  two rows it touched rather than the fifty on screen, which was the whole
 *  cost of a keystroke. */
const HistoryRow = memo(function HistoryRow({
  commit,
  row,
  remotes,
  lanes,
  isHead,
  isSelected,
  hasCursor,
  repeatsAuthor,
  bisectMark,
  top,
  height,
  onSelect,
  onMenu,
}: RowProps) {
  const tip = useTip();
  const { copied, copy } = useCopy();

  return (
    <div
      data-oid={commit.oid}
      // The graph's casing follows the fill, so it has to know which fill.
      data-selected={hasCursor ? "true" : isSelected ? "quiet" : undefined}
      className={[
        ROW,
        // A fill is the selection and only the selection: blue while the
        // keyboard is on this list, grey once it has moved to the files.
        // HEAD is marked in its own colour, by the ring, the chip and the
        // weight, so it can be selected or not without changing its mark.
        hasCursor ? "bg-select" : isSelected ? "bg-chrome-alt" : "hover:bg-surface-alt",
      ]
        .filter(Boolean)
        .join(" ")}
      // The chips take the colour of the lane this commit sits on.
      style={{ height, top, "--lane": laneColor(row.color) } as CSSProperties}
      onMouseDown={() => onSelect(commit)}
      // Select first, so the menu always acts on the row it was raised over
      // rather than on whatever was selected before.
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(commit, { x: e.clientX, y: e.clientY });
      }}
    >
      <CommitGraph row={row} lanes={lanes} height={ROW_HEIGHT} isHead={isHead} />

      {/* The column the splitter occupies in the header. Rows have to
          reserve it too, or every heading sits four pixels off the values
          under it. */}
      <span />

      {/* The checked-out commit is set in bold as well as ringed in the
          graph: the ring can sit in a folded lane. */}
      <span
        className={
          "overflow-hidden text-ellipsis whitespace-nowrap" + (isHead ? " font-semibold" : "")
        }
      >
        {bisectMark && <span className={`ref-chip ref-bisect-${bisectMark}`}>{bisectMark}</span>}
        {refChips(commit.refs, remotes).map((ref) => (
          <span key={ref.name} className={`ref-chip ${ref.className}`} {...tip(ref.title)}>
            {ref.label}
          </span>
        ))}
        <span className="align-middle">{commit.subject}</span>
      </span>

      <span className={DATE} {...tip(fullDate(commit.timestamp))}>
        {formatDate(commit.timestamp)}
      </span>
      <span
        className={`overflow-hidden text-ellipsis whitespace-nowrap text-small ${
          repeatsAuthor ? "text-text-faint" : "text-text-dim"
        }`}
        {...tip(commit.author, undefined, commit.email)}
      >
        {repeatsAuthor ? "″" : commit.author}
      </span>
      <CopyHash
        short={commit.short}
        copied={copied === commit.oid}
        onCopy={() => void copy(commit.oid, commit.oid, commit.short)}
      />
    </div>
  );
});

const HOUR = 3_600;
const DAY = 86_400;

/** Recent commits by distance, older ones by date.
 *
 *  "3 h ago" answers what a person scanning this week's work is asking;
 *  "2026-09-05" answers what someone reading last year's is. The switch is
 *  at a week, past which relative counts stop being a thing anyone feels.
 *  Absolute dates are written year first, so they sort the way they read. */
function formatDate(seconds: number): string {
  const delta = Date.now() / 1000 - seconds;

  if (delta < 60) return "just now";
  if (delta < HOUR) return `${Math.round(delta / 60)} min ago`;
  if (delta < DAY) return `${Math.round(delta / HOUR)} h ago`;
  if (delta < 2 * DAY) return "yesterday";
  if (delta < 7 * DAY) return `${Math.round(delta / DAY)} days ago`;

  const date = new Date(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function fullDate(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}
