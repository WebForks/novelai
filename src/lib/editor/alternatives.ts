// The versions of a reply the versions menu offers: its retries, and the replies sent again after the reader deleted one
// (the generate route stores which reply a new one replaces as `replacesNodeId`), with their own retries.
export type VersionNode = { id: string; parentId: string | null; selectedChildId?: string | null; kind?: string; generationMetadata?: unknown };

export function replacedReplyId(metadata: unknown) {
  return metadata && typeof metadata === "object" && "replacesNodeId" in metadata && typeof metadata.replacesNodeId === "string" ? metadata.replacesNodeId : null;
}

// `branch` runs from the story start to the current version. Returns the versions of the branch's latest reply, oldest first.
export function replyVersions<T extends VersionNode>(nodes: T[], branch: T[]): T[] {
  const latest = branch.findLast((node) => node.kind === "generation");
  if (!latest) return [];
  const generations = nodes.filter((node) => node.kind === "generation"), ids = new Set(generations.map((node) => node.id)), parent = new Map<string, string>();
  const find = (key: string) => {
    let root = key;
    while (parent.has(root)) root = parent.get(root)!;
    for (let node = key; node !== root;) { const next = parent.get(node)!; parent.set(node, root); node = next; }
    return root;
  };
  const join = (a: string, b: string) => { const rootA = find(a), rootB = find(b); if (rootA !== rootB) parent.set(rootA, rootB); };
  for (const node of generations) {
    // Retries share their parent; a reply sent after another was deleted joins that reply.
    join(node.id, `parent:${node.parentId}`);
    const replaced = replacedReplyId(node.generationMetadata);
    if (replaced && ids.has(replaced)) join(node.id, replaced);
  }
  const root = find(latest.id);
  return generations.filter((node) => find(node.id) === root);
}

// Where picking each version lands. A version that was deleted and sent again opens as it was written, since the rest of its branch
// is the deletion; any other version opens where its branch was left, so the edits made after it come back with it.
export function versionLandings<T extends VersionNode>(versions: T[], nodesById: Map<string, T>): Map<string, T> {
  const ids = new Set(versions.map((version) => version.id)), replaced = new Set<string>();
  for (const version of versions) {
    const seen = new Set<string>();
    for (let node = version.parentId ? nodesById.get(version.parentId) : undefined; node && !seen.has(node.id); node = node.parentId ? nodesById.get(node.parentId) : undefined) {
      seen.add(node.id);
      if (ids.has(node.id)) replaced.add(node.id);
    }
  }
  return new Map(versions.map((version) => {
    if (replaced.has(version.id)) return [version.id, version];
    const seen = new Set<string>();
    let tip = version;
    while (tip.selectedChildId && !seen.has(tip.id)) { seen.add(tip.id); const next = nodesById.get(tip.selectedChildId); if (!next) break; tip = next; }
    return [version.id, tip];
  }));
}
