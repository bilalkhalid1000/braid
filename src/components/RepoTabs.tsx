import { useRef, useState } from "react";

import type { RepoInfo } from "../lib/api";
import { landingIndex } from "../lib/tabOrder";
import { LIBRARY_TAB } from "../lib/library";
import { IconPlus } from "./icons";
import { useTip } from "./Tip";

/** How far the pointer moves before a press becomes a drag.
 *
 *  Without it every click is a one-pixel drag and the tab you meant to select
 *  twitches as you release. */
const THRESHOLD = 5;

/** The space between two tabs, which the lane a dragged one leaves includes.
 *  The strip's own gap-2, in pixels. */
const GAP = 4;

interface Drag {
  id: string;
  from: number;
  /** Where it would land if released now. */
  to: number;
  /** Pointer travel since the press, in pixels. */
  dx: number;
}

/** Tab positions as they were when the drag began.
 *
 *  Measured once. Nothing in the DOM moves until the drag commits, so these
 *  stay true for its whole duration — which is the point: read live, they would
 *  describe a strip that is already shifting under the pointer. */
interface Geometry {
  lefts: number[];
  widths: number[];
  min: number;
  max: number;
}

/** What a tab says about its repository without being opened. */
export interface TabState {
  /** Staged, unstaged and untracked together: work not yet committed. */
  changed: number;
  conflicted: number;
  ahead: number;
  behind: number;
  branch: string | null;
}

interface Props {
  repos: RepoInfo[];
  activeId: string | null;
  /** The state of a repository's tree, where it is known. */
  stateFor?: (id: string) => TabState | undefined;
  /** True while a modifier is held, which reveals the jump numbers. */
  modHeld: boolean;
  digitFor: (index: number) => number | null;
  commandFor: (index: number) => string | undefined;
  onAdd: (event: React.MouseEvent) => void;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onReorder: (from: number, to: number) => void;
  /** Right-click on a tab, at that point. */
  onMenu: (id: string, at: { x: number; y: number }) => void;
}

/** The repository tabs, rearranged by dragging.
 *
 *  A tab lifts out of the strip and the strip holds its lane open: the tabs it
 *  passes slide aside by exactly its width, and the gap that follows the
 *  pointer is where it will land. That gap is the whole indicator — a marker
 *  line drawn on top would say the same thing twice in a strip this short.
 *
 *  The order in the DOM does not change until the drag ends. Reordering as it
 *  went would move the tab out from under the pointer and straight back again,
 *  which reads as a flicker and is one of the ways this kind of drag goes
 *  wrong; here it cannot happen, because there is nothing to oscillate.
 */
/* A tab is a thing you press and drag, not a passage you read: without
   select-none a drag paints the repository name blue and leaves a selection
   behind it. */
const TAB =
  "group flex h-14 max-w-[240px] flex-none items-center gap-3 pl-5 pr-3 border-0 rounded-sm " +
  "whitespace-nowrap cursor-default select-none hover:cursor-grab";

const RESTING = "bg-transparent text-text-dim hover:bg-chrome-alt hover:text-text";
const ACTIVE =
  "bg-surface font-medium text-text shadow-[0_0_0_1px_var(--color-border),0_1px_2px_rgb(16_22_34/8%)]";

/* Lifted out of the strip: no transition, because it is following the pointer
   rather than settling into a place. */
const LIFTED =
  "z-[2] bg-raised! text-text shadow-pop! transition-none cursor-grabbing";

const KEY = "h-[14px] min-w-[14px] px-[3px] animate-tab-key-in";

/* The mark for work in the tree. A dot rather than a count: the number is
   in the status bar once the tab is in front, and here the question is only
   whether there is anything to come back for. Conflicts are the one state
   worth a colour of their own. */
const DOT = "size-[6px] flex-none rounded-full";

/* Unpushed and unpulled commits, as the arrows the status bar and the
   branch list use for the same thing: green going out, red coming in. */
const AHEAD = "flex-none font-mono text-micro text-added";
const BEHIND = "flex-none font-mono text-micro text-removed";

/** What the dot and the count mean, in words, for the tab's tip. */
function describe(state: TabState): string {
  const parts: string[] = [];
  if (state.conflicted > 0) parts.push(`${state.conflicted} conflicted`);
  if (state.changed > 0) parts.push(`${state.changed} changed`);
  if (state.ahead > 0) parts.push(`${state.ahead} to push`);
  if (state.behind > 0) parts.push(`${state.behind} to pull`);
  return parts.join(" · ");
}

export function RepoTabs({
  repos,
  activeId,
  stateFor,
  modHeld,
  digitFor,
  commandFor,
  onAdd,
  onSelect,
  onClose,
  onReorder,
  onMenu,
}: Props) {
  const tip = useTip();
  const strip = useRef<HTMLDivElement>(null);
  const start = useRef({ x: 0, index: -1 });
  const geometry = useRef<Geometry | null>(null);
  /** Set by a completed drag so the click that follows it does not also
   *  switch repository: moving a tab is arranging, not choosing. */
  const moved = useRef(false);

  const [drag, setDrag] = useState<Drag | null>(null);

  const measure = (index: number): Geometry | null => {
    const tabs = strip.current?.querySelectorAll<HTMLElement>("[data-tab]");
    if (!tabs || tabs.length === 0) return null;

    const boxes = Array.from(tabs, (tab) => tab.getBoundingClientRect());
    const first = boxes[0]!;
    const last = boxes[boxes.length - 1]!;
    const own = boxes[index]!;

    return {
      lefts: boxes.map((b) => b.left),
      widths: boxes.map((b) => b.width),
      // How far it may travel before its edges leave the run of tabs.
      min: first.left - own.left,
      max: last.right - own.right,
    };
  };

  /** How far a tab is pushed aside to open the lane. */
  const shift = (index: number) => {
    if (!drag || !geometry.current) return 0;

    const { from, to } = drag;
    const width = geometry.current.widths[from]! + GAP;

    if (index === from) return drag.dx;
    if (from < to && index > from && index <= to) return -width;
    if (from > to && index >= to && index < from) return width;

    return 0;
  };

  const stop = () => {
    start.current = { x: 0, index: -1 };
    geometry.current = null;
    setDrag(null);
  };

  return (
    <div className="flex min-w-0 flex-1 self-stretch items-center gap-2 overflow-x-auto px-4 [scrollbar-width:none]" ref={strip}>
      {repos.map((repo, index) => {
        const offset = shift(index);
        // Spread first, then overridden below: the tab needs the tip's own
        // dismiss-on-press *and* its drag, and a bare spread would silently
        // replace one with the other.
        const shelf = repo.root === "";
        const state = shelf ? undefined : stateFor?.(repo.id);
        const note = state && describe(state);
        // The list has no path to describe, so its tip says what it is.
        const tipProps = shelf
          ? repo.id === LIBRARY_TAB
            ? tip("Every repository you have added", "repo.library")
            : tip("Open pull requests in every repository", "repo.pullRequests")
          : tip(
              state?.branch ? `${repo.root} — ${state.branch}` : repo.root,
              commandFor(index),
              note || undefined,
            );
        const closeTip = tip("Close repository", "repo.close");

        return (
          <div
            key={repo.id}
            data-tab={repo.id}
            className={[
              TAB,
              repo.id === activeId ? ACTIVE : RESTING,
              drag?.id === repo.id && LIFTED,
              drag && drag.id !== repo.id && "transition-transform duration-150 ease-[cubic-bezier(0.2,0.7,0.3,1)]",
            ]
              .filter(Boolean)
              .join(" ")}
            style={offset ? { transform: `translateX(${offset}px)` } : undefined}
            {...tipProps}
            onClick={() => {
              if (moved.current) {
                moved.current = false;
                return;
              }
              onSelect(repo.id);
            }}
            onPointerDown={(e) => {
              tipProps.onPointerDown();

              // Left button only: right is a menu and middle is a close in
              // every other tabbed thing.
              if (e.button !== 0) return;

              // A reorder moves the tab in the DOM, and the click the last drag was
              // to swallow may then never arrive. A new press starts clean, or it
              // would swallow this one.
              moved.current = false;
              e.currentTarget.setPointerCapture(e.pointerId);
              start.current = { x: e.clientX, index };
            }}
            onPointerMove={(e) => {
              const { x, index: from } = start.current;
              if (from === -1) return;

              const travel = e.clientX - x;
              if (!drag && Math.abs(travel) < THRESHOLD) return;

              const g = geometry.current ?? measure(from);
              if (!g) return;
              geometry.current = g;

              // Held inside the run of tabs: a tab dragged past the end has
              // nowhere further to go, and letting it slide out over the
              // window would suggest it does.
              const dx = Math.min(Math.max(travel, g.min), g.max);

              setDrag({
                id: repo.id,
                from,
                to: landingIndex(g.lefts, g.widths, from, dx),
                dx,
              });
            }}
            onPointerUp={(e) => {
              e.currentTarget.releasePointerCapture(e.pointerId);

              if (drag && drag.to !== drag.from) {
                moved.current = true;
                onReorder(drag.from, drag.to);
              } else if (drag) {
                // Dragged and put back. Still a drag, so it should not also
                // change which repository is showing.
                moved.current = true;
              }

              stop();
            }}
            // A drag that ends off the strip must not leave a tab lifted.
            onPointerCancel={stop}
            onContextMenu={(e) => {
              e.preventDefault();
              onMenu(repo.id, { x: e.clientX, y: e.clientY });
            }}
          >
            {modHeld && digitFor(index) !== null && (
              <kbd className={`${KEY} ${repo.id === activeId ? "bg-accent border-accent text-on-accent" : ""}`}>
                {digitFor(index)}
              </kbd>
            )}

            <span className="overflow-hidden text-ellipsis">{repo.name}</span>

            {state && state.conflicted > 0 ? (
              <span className={`${DOT} bg-conflict`} aria-label="conflicts" />
            ) : state && state.changed > 0 ? (
              <span className={`${DOT} bg-modified`} aria-label="uncommitted changes" />
            ) : null}
            {state && state.ahead > 0 && <span className={AHEAD}>&uarr;{state.ahead}</span>}
            {state && state.behind > 0 && <span className={BEHIND}>&darr;{state.behind}</span>}

            <span
              // Always there on the tab in front; on the others it waits for
              // the pointer, so a row of tabs is a row of names.
              className={`flex size-8 flex-none items-center justify-center rounded-[4px] text-lead leading-none text-text-faint hover:cursor-pointer hover:bg-border hover:text-text ${
                repo.id === activeId ? "" : "opacity-0 group-hover:opacity-100"
              }`}
              {...closeTip}
              onPointerDown={(e) => {
                closeTip.onPointerDown();
                // Not a drag handle: grabbing the × should not pick the tab up.
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.stopPropagation();
                onClose(repo.id);
              }}
            >
              &times;
            </span>
          </div>
        );
      })}

      {/* Inside the strip, so it stays at the end of the tabs rather than
          floating in place while they scroll past it. */}
      <button
        className="flex size-14 flex-none items-center justify-center rounded-sm border-0 bg-transparent p-0 text-text-dim cursor-pointer hover:bg-chrome-alt hover:text-text [&_svg]:size-7"
        aria-label="Open or create a repository"
        {...tip("Open or create a repository", "repo.open")}
        onClick={onAdd}
      >
        <IconPlus />
      </button>
    </div>
  );
}
