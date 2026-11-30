import type { GhAccount } from "../lib/api";
import type { GhSetup } from "../lib/pulls";
import { useCopy } from "../lib/useCopy";
import { useTip } from "./Tip";

/** The usual way to install gh where Braid is running. Anything else is on
 *  the download page. */
function installCommands(): [string, string][] {
  const agent = navigator.userAgent;
  if (/Windows/i.test(agent)) return [["Windows", "winget install --id GitHub.cli"]];
  if (/Mac OS X|Macintosh/i.test(agent)) return [["macOS", "brew install gh"]];
  return [
    ["Arch", "sudo pacman -S github-cli"],
    ["Debian, Ubuntu", "sudo apt install gh"],
    ["Fedora", "sudo dnf install gh"],
  ];
}

const PANEL = "mt-10 grid max-w-[60ch] gap-5";
const STEP = "grid gap-2";
const STEP_TITLE = "m-0 text-small font-semibold text-text";
const BODY = "m-0 text-small text-text-dim";

/** A command to run in a terminal, with a way to copy it. */
function Command({ label, text }: { label?: string; text: string }) {
  const { copy, copied } = useCopy();

  return (
    <div className="flex items-center gap-3">
      {label && <span className="w-28 flex-none text-small text-text-faint">{label}</span>}
      <code className="min-w-0 flex-1 truncate rounded-sm border border-border bg-surface-alt px-3 py-[5px] font-mono text-small">
        {text}
      </code>
      <button className="btn btn-small min-w-[68px] flex-none text-center" onClick={() => void copy(text, text)}>
        {copied === text ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** A token from the environment overrides whatever `gh auth login` stores. */
const fromEnvironment = (account: GhAccount) => /^(GH|GITHUB)_(ENTERPRISE_)?TOKEN$/.test(account.tokenSource ?? "");

/** gh reports a rejected token as the raw HTTP response; say it in a line. */
export function failureOf(account: GhAccount): string {
  const raw = account.error ?? "";
  const status = /status code: (\d{3}[^"\\]*?)\s*body:/.exec(raw)?.[1];
  const message = /message\\?":\s*\\?"([^"\\]+)/.exec(raw)?.[1];
  const why =
    status || message
      ? [status, message].filter(Boolean).join(": ")
      : raw || (account.state === "timeout" ? "GitHub did not answer" : "the sign-in no longer works");
  const who = account.login
    ? `${account.login} on ${account.host}`
    : fromEnvironment(account)
      ? `The token in ${account.tokenSource} for ${account.host}`
      : account.host;
  return `${who}: ${why}`;
}

/** What to do before the list can be read: install gh, sign in, or fix a
 *  sign-in that has stopped working. Shown in place of the list, so a missing
 *  gh is said once rather than as one error per repository. */
export function GhSetupPanel({
  setup,
  checking,
  onCheck,
  onBrowse,
}: {
  setup: Exclude<GhSetup, { kind: "ready" }>;
  checking: boolean;
  onCheck: () => void;
  onBrowse: (url: string) => void;
}) {
  const checkAgain = (
    <div className="flex items-center gap-3">
      <button className="btn-primary" disabled={checking} onClick={onCheck}>
        {checking ? "Checking…" : "Check again"}
      </button>
    </div>
  );

  if (setup.kind === "missing") {
    return (
      <section className={PANEL}>
        <div className={STEP}>
          <h2 className="m-0 text-lead font-semibold">The GitHub CLI is not installed</h2>
          <p className={BODY}>
            Braid lists and manages pull requests through <span className="font-mono">gh</span>, GitHub's own command
            line tool, so it uses the GitHub sign-in you already have rather than one of its own. It was not found on
            the PATH Braid runs with.
          </p>
        </div>

        <div className={STEP}>
          <h3 className={STEP_TITLE}>1. Install it</h3>
          {installCommands().map(([label, text]) => (
            <Command key={text} label={label} text={text} />
          ))}
          <p className={BODY}>
            Anything else:{" "}
            <button
              className="cursor-pointer border-0 bg-transparent p-0 text-accent hover:underline [font:inherit]"
              onClick={() => onBrowse("https://cli.github.com")}
            >
              cli.github.com
            </button>
          </p>
        </div>

        <div className={STEP}>
          <h3 className={STEP_TITLE}>2. Sign in</h3>
          <Command text="gh auth login" />
        </div>

        {checkAgain}
      </section>
    );
  }

  if (setup.kind === "signedOut") {
    return (
      <section className={PANEL}>
        <div className={STEP}>
          <h2 className="m-0 text-lead font-semibold">Sign in to GitHub</h2>
          <p className={BODY}>
            The GitHub CLI {setup.version} is installed, but not signed in to any account. Run this in a terminal and
            follow its prompts:
          </p>
          <Command text="gh auth login" />
        </div>
        {checkAgain}
      </section>
    );
  }

  return (
    <section className={PANEL}>
      <div className={STEP}>
        <h2 className="m-0 text-lead font-semibold">GitHub sign-in needs attention</h2>
        <p className={BODY}>
          The GitHub CLI {setup.version} is signed in, but GitHub is not accepting it. The token has most likely expired
          or been revoked.
        </p>
        <ul className="m-0 grid list-none gap-1 p-0">
          {setup.accounts.map((account) => (
            <li key={account.host + account.login} className="text-small text-removed">
              {failureOf(account)}
            </li>
          ))}
        </ul>
      </div>
      {setup.accounts.some(fromEnvironment) ? (
        <div className={STEP}>
          <h3 className={STEP_TITLE}>Replace or remove the token</h3>
          <p className={BODY}>
            It comes from the <span className="font-mono">{setup.accounts.find(fromEnvironment)!.tokenSource}</span>{" "}
            environment variable, which overrides any account <span className="font-mono">gh auth login</span> stores.
            Set it to a working token, or unset it, and restart Braid so it sees the change.
          </p>
        </div>
      ) : (
        <div className={STEP}>
          <h3 className={STEP_TITLE}>Sign in again</h3>
          {[...new Set(setup.accounts.map((account) => account.host))].map((host) => (
            <Command key={host} text={host === "github.com" ? "gh auth login" : `gh auth login --hostname ${host}`} />
          ))}
        </div>
      )}
      {checkAgain}
    </section>
  );
}

/** One line under the heading saying what the list is being read with. */
export function GhStatusLine({ setup }: { setup: Extract<GhSetup, { kind: "ready" }> }) {
  const tip = useTip();

  return (
    <p className="mt-2 mb-0 flex flex-wrap items-center gap-x-2 text-small text-text-faint">
      <span className={`h-[7px] w-[7px] rounded-full ${setup.problem ? "bg-modified" : "bg-added"}`} aria-hidden />
      <span>GitHub CLI {setup.version}</span>
      {setup.accounts.map((account) => (
        <span
          key={account.host + account.login}
          {...tip(
            `${account.login} on ${account.host}`,
            undefined,
            [account.scopes ? `Scopes: ${account.scopes}` : "", account.tokenSource ? `Token from ${account.tokenSource}` : ""]
              .filter(Boolean)
              .join(" · ") || undefined,
          )}
        >
          · signed in as <span className="text-text-dim">{account.login}</span>
          {account.host !== "github.com" && ` on ${account.host}`}
        </span>
      ))}
      {setup.problem && (
        <span className="text-modified">· could not read who it is signed in as ({setup.problem}). Updating gh fixes this.</span>
      )}
    </p>
  );
}
