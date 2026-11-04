// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";

/** The dialog talks to the backend for settings and for the terminal list.
 *  Neither exists in a test, and neither is what is being tested. */
const saved: Settings[] = [];

vi.mock("../lib/api", () => ({
  api: {
    loadSettings: () => Promise.resolve({}),
    saveSettings: (settings: Settings) => {
      saved.push(settings);
      return Promise.resolve();
    },
    terminalOptions: () =>
      Promise.resolve([
        { id: "auto", label: "Choose automatically" },
        { id: "wt", label: "Windows Terminal" },
        { id: "custom", label: "Custom command" },
      ]),
    appVersion: () => Promise.resolve({ version: "0.0.0", channel: "" }),
  },
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // jsdom implements no layout, so it has no scrollIntoView. The components
  // that follow a cursor call it; stubbing here keeps that out of the code.
  Element.prototype.scrollIntoView = vi.fn();

  saved.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** Press a key on whatever currently has the focus. */
function press(key: string) {
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

async function open() {
  const { SettingsProvider } = await import("../lib/settings");
  const { SettingsDialog } = await import("./SettingsDialog");
  const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <SettingsProvider>
          <SettingsDialog onClose={() => {}} />
        </SettingsProvider>
      </QueryClientProvider>,
    );
  });

  // Let the stored settings land, or every change is written over on load.
  await act(async () => {
    await Promise.resolve();
  });
}

const theme = () => host.querySelector<HTMLSelectElement>("select")!;

describe("the settings dialog, by keyboard alone", () => {
  it("opens with the keyboard on itself", async () => {
    await open();

    expect(document.activeElement).toBe(host.querySelector('[role="dialog"]'));
  });

  it("changes a select with the arrow keys", async () => {
    await open();

    expect(theme().value).toBe(DEFAULT_SETTINGS.theme);

    press("ArrowRight");

    expect(theme().value).not.toBe(DEFAULT_SETTINGS.theme);
  });

  it("changes a select with l, the way the rest of the app moves", async () => {
    await open();

    press("l");

    expect(theme().value).not.toBe(DEFAULT_SETTINGS.theme);
  });

  it("changes the select the user is actually looking at", async () => {
    // Reaching a control by Tab or by clicking it moves the focus but not the
    // cursor. If those two disagree, the arrow key changes some other row and
    // the one on screen never moves -- while the native change is suppressed,
    // so nothing happens at all.
    await open();

    const select = theme();
    act(() => select.focus());

    press("ArrowRight");

    expect(select.value).not.toBe(DEFAULT_SETTINGS.theme);
  });

  it("keeps the cursor's row on screen as the keys move it", async () => {
    await open();
    const scrolled = Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>;
    scrolled.mockClear();

    press("ArrowDown");
    press("ArrowDown");

    // Once per move, asking for the nearest edge: a row below the fold comes
    // up just far enough, and one already in view is left where it is.
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
    expect(scrolled.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("changes a select further down the page, not the one at the top", async () => {
    // The first select is also the first row, so focus and the cursor agree by
    // accident. Reaching any other one is where they come apart.
    await open();

    const selects = [...host.querySelectorAll<HTMLSelectElement>("select")];
    const terminal = selects[1]!;
    const before = theme().value;

    act(() => terminal.focus());
    press("ArrowRight");

    expect(theme().value).toBe(before);
    expect(terminal.value).not.toBe("auto");
  });

  it("moves through the shortcut list, which used to need Tab", async () => {
    await open();

    press("3");
    expect(host.querySelectorAll("[data-command]").length).toBeGreaterThan(0);

    press("ArrowDown");

    expect(host.querySelector("[data-command][data-at]")).not.toBeNull();
  });

  it("records a key with Enter on the highlighted command", async () => {
    await open();

    press("3");
    press("ArrowDown");
    press("Enter");

    // The slot goes into recording, which is what the "+" at the end of a row
    // does with the mouse.
    expect(host.querySelector("[data-recording]")).not.toBeNull();
  });

  it("toggles a checkbox with Enter once the cursor is on it", async () => {
    await open();

    const before = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked;
    press("ArrowDown");
    press("Enter");

    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(
      !before,
    );
  });

  it("searches every section, and the keys act on what it found", async () => {
    await open();

    press("/");
    const box = document.activeElement as HTMLInputElement;
    expect(box.type).toBe("search");

    // React only hears a value set the way the browser sets it.
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        box,
        "whitespace",
      );
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Ignore whitespace lives in Diff, not in General where the dialog opened.
    const rows = [...host.querySelectorAll("[data-row]")];
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Ignore whitespace"),
    ]);

    const toggle = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const before = toggle().checked;
    press("ArrowDown");
    press("Enter");
    expect(toggle().checked).toBe(!before);

    // Escape clears the search before it would close anything.
    press("Escape");
    expect(host.querySelectorAll("[data-row]").length).toBeGreaterThan(1);
  });
});
