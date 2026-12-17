// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SettingsProvider } from "../lib/settings";
import { CommitDetail } from "./CommitDetail";

vi.mock("../lib/api", () => ({
  api: {
    loadSettings: () => Promise.resolve({}),
    saveSettings: () => Promise.resolve(),
    commitDetail: (_repo: string, oid: string) =>
      Promise.resolve({
        oid,
        short: oid,
        subject: `subject ${oid}`,
        body: "",
        author: "Sana",
        timestamp: 0,
        parents: [],
        additions: 1,
        deletions: 0,
        files: [{ path: `${oid}.ts`, oldPath: null, additions: 1, deletions: 0, binary: false }],
      }),
    commitFileDiff: (_repo: string, _oid: string, path: string) =>
      Promise.resolve({ path, additions: 1, deletions: 0, binary: false, hunks: [] }),
  },
}));

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  client = new QueryClient();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (oid: string, initialPath?: string) =>
  act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <SettingsProvider>
          <CommitDetail repoId="r" oid={oid} initialPath={initialPath} />
        </SettingsProvider>
      </QueryClientProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

it("drops a file's diff when another commit is picked", async () => {
  await show("aaa", "aaa.ts");
  await show("aaa", "aaa.ts");
  expect(host.textContent).toContain("aaa.ts");

  await show("bbb");
  await show("bbb");

  expect(host.textContent).toContain("subject bbb");
  expect(host.textContent).not.toContain("aaa.ts");
  expect(host.textContent).toContain("Select a file to see what changed");
});
