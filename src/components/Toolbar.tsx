import { Fragment, type MouseEvent, type ReactNode } from "react";

import { IconCaret } from "./icons";
import { useTip } from "./Tip";

export interface ToolbarAction {
  key: string;
  label: string;
  icon: ReactNode;
  onClick: (event: MouseEvent) => void;
  disabled?: boolean;
  /** Small count after the label, as on Pull and Push. */
  badge?: number;
  /** Something the repository would be better for doing now, in a sentence.
   *  Marks the button with a dot and puts the sentence in its tip, so the
   *  suggestion is seen without being in the way. */
  attention?: string;
  /** Filled treatment. Reserved for the one action the current state is
   *  asking for, so the toolbar has a subject rather than twelve equals. */
  primary?: boolean;
  /** Command this button runs, so its tip can show the key. */
  commandId?: string;
  /** Its operation is running. The button says so and refuses a second go. */
  busy?: boolean;
  /** Why the button is unavailable, when it is. */
  disabledReason?: string;
  /** Right-click: the button's variants, for the ones that have any. */
  onContextMenu?: (event: MouseEvent) => void;
  /** Draws the small caret that says a menu is behind this button. Set for
   *  one that opens a menu on click, and for one whose right-click has
   *  variants -- which is otherwise a thing nobody finds. */
  hasMenu?: boolean;
}

interface Props {
  /** Each inner array renders as a group, separated by a rule. */
  groups: ToolbarAction[][];
}

/* A container, so the labels can answer to the width of the bar rather than to
   a guess at it. One line, icon beside label: stacked, the bar was the tallest
   thing on screen and held the least. */
const BAR = "@container flex-none bg-chrome";
const INNER = "flex h-20 items-center px-4";

/* The last group is ways of looking rather than of changing, so it stands
   apart at the far end. */
const GROUP = "flex items-center gap-1 last:ml-auto last:pl-6";
const RULE = "mx-4 h-9 w-px flex-none bg-border";

/* Sync keeps its words until there is truly no room; the rest fall back to
   their icons first. The name is still on each as its label and in its tip.
   A repository with submodules has one more button, so its words run out of
   room sooner. Both leave slack for two-digit counts. */
const LABELS = {
  usual: { first: "@max-[840px]:hidden", rest: "@max-[1250px]:hidden" },
  crowded: { first: "@max-[880px]:hidden", rest: "@max-[1370px]:hidden" },
};
const USUAL_COUNT = 13;

const BUTTON =
  "flex h-15 flex-none items-center gap-3 px-4 border-0 rounded-sm " +
  "text-body cursor-pointer [&_svg]:size-8 " +
  "disabled:text-text-faint disabled:cursor-default disabled:opacity-55";

/* Separate from the base, not overridden on top of it: two utilities for one
   property are settled by the order the stylesheet emits them, and the filled
   button once lost its fill to bg-transparent that way. */
const QUIET = "bg-transparent text-text enabled:hover:bg-chrome-alt";

const PRIMARY =
  "bg-accent font-medium text-on-accent enabled:hover:brightness-[1.08]";

/* A running button stays at full strength: it is not unavailable, it is busy,
   and fading it would say the wrong thing about why it cannot be pressed. */
const BUSY = "disabled:opacity-100 disabled:text-text-dim";

const BADGE =
  "min-w-8 px-2 rounded-full font-mono text-micro leading-[16px] text-center";

/* A count would claim a number there is not. A dot in the amber that marks
   uncommitted work on a tab says "worth a look" and nothing more. */
const ATTENTION =
  "absolute -top-[3px] -right-[5px] size-[9px] rounded-full bg-modified " +
  "ring-2 ring-chrome";

/* The caret sits on the label's right, small and faint: a mark that there
   is more, not a second control. */
const CARET = "-ml-1 flex text-text-faint [&_svg]:size-5!";

export function Toolbar({ groups }: Props) {
  const tip = useTip();
  const count = groups.reduce((sum, group) => sum + group.length, 0);
  const label = count > USUAL_COUNT ? LABELS.crowded : LABELS.usual;

  return (
    <div className={BAR}>
      <div className={INNER}>
        {groups.map((group, i) => (
          <Fragment key={i}>
            {i > 0 && i < groups.length - 1 && <span className={RULE} />}
            <div className={GROUP}>
              {group.map((action) => (
                <button
                  key={action.key}
                  className={[BUTTON, action.primary ? PRIMARY : QUIET, action.busy && BUSY]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={action.onClick}
                  onContextMenu={
                    action.onContextMenu &&
                    ((e) => {
                      e.preventDefault();
                      action.onContextMenu?.(e);
                    })
                  }
                  // Disabled while it runs: a second Push before the first has
                  // answered is never what was meant, and git would take the lock
                  // and fail anyway.
                  disabled={action.disabled || action.busy}
                  aria-busy={action.busy}
                  aria-label={action.label}
                  {...tip(
                    action.label,
                    action.commandId,
                    action.disabled
                      ? action.disabledReason
                      : action.attention
                        ? action.attention
                        : action.hasMenu && action.onContextMenu
                          ? "Right-click for more"
                          : undefined,
                  )}
                >
                  <span
                    className={
                      action.busy
                        ? "relative flex size-8 items-center justify-center leading-[0]"
                        : "relative block leading-[0]"
                    }
                  >
                    {/* The spinner takes the icon's place rather than sitting
                        beside it, so nothing on the bar moves while it runs. */}
                    {action.busy ? <span className="spinner size-6" /> : action.icon}
                    {!action.busy && !action.badge && action.attention ? (
                      <span className={ATTENTION} aria-label="Suggested" />
                    ) : null}
                  </span>
                  <span className={i === 0 ? label.first : label.rest}>{action.label}</span>
                  {/* After the label rather than on the icon's corner: a number
                      is read, and at that size on a corner it only covered the
                      thing it was counting. */}
                  {action.badge ? (
                    <span
                      className={`${BADGE} ${
                        action.primary ? "bg-on-accent/20" : "bg-chrome-alt text-text-dim"
                      }`}
                    >
                      {action.badge}
                    </span>
                  ) : null}
                  {action.hasMenu && <span className={CARET} aria-hidden><IconCaret /></span>}
                </button>
              ))}
            </div>
          </Fragment>
        ))}
      </div>
    </div>
  );
}
