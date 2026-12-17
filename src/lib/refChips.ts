/** How a commit's refs are written beside its subject.
 *
 *  `git log` decorates with everything that points at a commit, which for an
 *  ordinary branch is its name twice: `login` and `origin/login`. The second
 *  says only "and the remote agrees", so it is cut down to the remote's name,
 *  and the subject gets the room back. */
export interface RefChip {
  /** The ref as git wrote it, unique on the commit. */
  name: string;
  label: string;
  /** In full, for the tip. */
  title: string;
  className: string;
}

const HEAD = "HEAD -> ";
const TAG = "tag: ";

/** `remotes` is what tells `origin/login` from a local `feature/login`: git
 *  writes both the same way. */
export function refChips(refs: string[], remotes: { name: string }[] = []): RefChip[] {
  const remoteOf = (ref: string) =>
    remotes.find((remote) => ref.startsWith(`${remote.name}/`))?.name;

  const local = new Set(
    refs
      .filter((ref) => !ref.startsWith(TAG) && !remoteOf(ref))
      .map((ref) => (ref.startsWith(HEAD) ? ref.slice(HEAD.length) : ref)),
  );

  return refs.flatMap<RefChip>((ref) => {
    if (ref.startsWith(HEAD)) {
      const label = ref.slice(HEAD.length);
      return [{ name: ref, label, title: `${label}, checked out`, className: "ref-head" }];
    }

    if (ref.startsWith(TAG)) {
      const label = ref.slice(TAG.length);
      return [{ name: ref, label, title: `Tag ${label}`, className: "ref-tag" }];
    }

    const remote = remoteOf(ref);
    if (!remote) return [{ name: ref, label: ref, title: ref, className: "ref-local" }];

    const branch = ref.slice(remote.length + 1);

    // Which branch the remote calls its default: true of every clone, and
    // about the remote rather than about this commit.
    if (branch === "HEAD") return [];

    // Shortened only beside the branch it pairs with. On its own the remote's
    // name would not say which branch it has here.
    const label = local.has(branch) ? remote : ref;
    return [{ name: ref, label, title: ref, className: "ref-remote" }];
  });
}
