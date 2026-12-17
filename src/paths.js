/**
 * Path bookkeeping for the tree after a rename.
 *
 * The panel keys expansion state and the open document by display path, so a
 * renamed folder would otherwise collapse its subtree and drop the reader out of
 * the open document. Pure module: testable without a DOM.
 */

/**
 * Join a parent path and a child name into one tree path.
 * @param {string} parentPath - parent display path, `''` for the root.
 * @param {string} name - child name.
 * @returns {string}
 */
export function childPath(parentPath, name) {
  return parentPath === '' ? name : `${parentPath}/${name}`;
}

/**
 * New display path of a renamed node: same parent, new last segment.
 * @param {string} oldPath - current display path.
 * @param {string} newName - new name for the last segment.
 * @returns {string}
 */
export function renamePath(oldPath, newName) {
  const index = oldPath.lastIndexOf('/');
  return childPath(index < 0 ? '' : oldPath.slice(0, index), newName);
}

/**
 * Rewrite expansion state and the selection from the old prefix to the new one.
 *
 * @param {{ expanded: Record<string, boolean>, selection: null | { id: string, path: string, name: string } }} state
 *   current expansion state and open document/folder.
 * @param {{ oldPath: string, newPath: string, nodeId: string, newName: string }} change
 *   the rename that just happened.
 * @returns {{ expanded: Record<string, boolean>, selection: typeof state.selection }}
 */
export function remapAfterRename(state, change) {
  const { oldPath, newPath, nodeId, newName } = change;
  const affected = path => path === oldPath || path.startsWith(`${oldPath}/`);
  const move = path => (affected(path) ? newPath + path.slice(oldPath.length) : path);

  const expanded = {};
  for (const [path, value] of Object.entries(state.expanded ?? {})) {
    expanded[move(path)] = value;
  }

  const selection = state.selection ?? null;
  if (selection === null) return { expanded, selection: null };

  const nextPath = move(selection.path);
  const nextName = selection.id === nodeId ? newName : selection.name;
  if (nextPath === selection.path && nextName === selection.name) {
    return { expanded, selection };
  }
  return { expanded, selection: { ...selection, path: nextPath, name: nextName } };
}

/**
 * Find one node by cloud id anywhere in a loaded tree.
 * @param {Array<object>} nodes - tree roots.
 * @param {string} id - node id.
 * @returns {object | null}
 */
export function findNodeById(nodes, id) {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (Array.isArray(node.children)) {
      const hit = findNodeById(node.children, id);
      if (hit !== null) return hit;
    }
  }
  return null;
}

/**
 * Rewrite a loaded tree with names the Host already confirmed.
 *
 * A tree read issued right after a rename can still carry the pre-rename listing
 * (the cloud listing lags by a moment), which made the row flip back to the old
 * name until the next refresh. Applying the confirmed name keeps the tree truthful
 * and keeps descendant paths consistent with it.
 *
 * @param {Array<object>} nodes - freshly loaded tree.
 * @param {Map<string, string>} overrides - node id → confirmed name.
 * @returns {Array<object>} the same array when nothing changed.
 */
export function applyNameOverrides(nodes, overrides) {
  if (!(overrides instanceof Map) || overrides.size === 0) return nodes;
  let changed = false;
  const walk = (list, prefix) =>
    list.map(node => {
      const confirmed = overrides.get(node.id);
      const name = typeof confirmed === 'string' && confirmed !== '' ? confirmed : node.name;
      const path = prefix === '' ? name : `${prefix}/${name}`;
      const next = { ...node, name, path };
      if (Array.isArray(node.children)) next.children = walk(node.children, path);
      if (next.name !== node.name || next.path !== node.path) changed = true;
      return next;
    });
  const result = walk(nodes, '');
  return changed ? result : nodes;
}

/**
 * Drop overrides the server has caught up with, so they do not live forever.
 * @param {Array<object>} nodes - tree as returned by the cloud (before overrides).
 * @param {Map<string, string>} overrides - node id → confirmed name.
 * @returns {number} how many overrides were dropped.
 */
export function pruneNameOverrides(nodes, overrides) {
  if (!(overrides instanceof Map) || overrides.size === 0) return 0;
  let dropped = 0;
  for (const [id, name] of [...overrides]) {
    const node = findNodeById(nodes, id);
    if (node !== null && node.name === name) {
      overrides.delete(id);
      dropped += 1;
    }
  }
  return dropped;
}

/** Parent display path of one tree path (`''` for root-level nodes). */
export function parentPathOf(path) {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

/** Find one node by display path anywhere in a loaded tree. */
export function findNodeByPath(nodes, path) {
  for (const node of nodes) {
    if (node.path === path) return node;
    if (Array.isArray(node.children)) {
      const hit = findNodeByPath(node.children, path);
      if (hit !== null) return hit;
    }
  }
  return null;
}

/** Rewrite a node (and its subtree) to live at `path`. */
function repathNode(node, path) {
  const next = { ...node, path };
  if (Array.isArray(node.children)) {
    next.children = node.children.map(child => repathNode(child, childPath(path, child.name)));
  }
  return next;
}

/**
 * Apply local, not-yet-listed tree changes on top of a loaded tree.
 *
 * Created nodes are inserted under their parent folder (when that folder is
 * present in the tree), deleted nodes are dropped together with their subtree,
 * and moved nodes are detached from where the listing still shows them and
 * re-inserted under the folder they were dropped on. The cloud listing lags a
 * moment behind writes, so without this a row vanished or appeared only on some
 * later refresh.
 *
 * @param {Array<object>} nodes - tree to patch.
 * @param {{ additions: Map<string, { parentPath: string, node: object }>, removals: Set<string>, moves?: Map<string, { parentPath: string }> }} patch
 *   pending local changes.
 * @returns {Array<object>} the same array when nothing had to change.
 */
export function applyTreePatch(nodes, patch) {
  const additions = patch !== null && patch !== undefined && patch.additions instanceof Map ? patch.additions : null;
  const removals = patch !== null && patch !== undefined && patch.removals instanceof Set ? patch.removals : null;
  const moves = patch !== null && patch !== undefined && patch.moves instanceof Map ? patch.moves : null;
  const hasAdditions = additions !== null && additions.size > 0;
  const hasRemovals = removals !== null && removals.size > 0;
  const hasMoves = moves !== null && moves.size > 0;
  if (!hasAdditions && !hasRemovals && !hasMoves) return nodes;

  // Only moves we can honour take part: the target folder must exist in this tree,
  // the node must not go into itself or its own subtree, and it must actually change
  // parent — anything else stays where the listing shows it.
  const planned = new Map();
  if (hasMoves) {
    for (const [id, entry] of moves) {
      const node = findNodeById(nodes, id);
      if (node === null) continue;
      if (entry.parentPath === node.path || entry.parentPath.startsWith(`${node.path}/`)) continue;
      if (parentPathOf(node.path) === entry.parentPath) continue;
      if (entry.parentPath !== '' && findNodeByPath(nodes, entry.parentPath) === null) continue;
      planned.set(id, entry);
    }
  }
  const movingIds = planned.size > 0 ? planned : null;
  const detached = [];
  const filter = list => {
    let changed = false;
    const kept = [];
    for (const node of list) {
      if (hasRemovals && removals.has(node.id)) {
        changed = true;
        continue;
      }
      if (movingIds !== null && movingIds.has(node.id)) {
        changed = true;
        detached.push(node);
        continue;
      }
      if (Array.isArray(node.children)) {
        const children = filter(node.children);
        if (children !== node.children) {
          changed = true;
          kept.push({ ...node, children });
          continue;
        }
      }
      kept.push(node);
    }
    return changed ? kept : list;
  };
  const base = filter(nodes);

  // What has to be (re)inserted, and where.
  const pending = [];
  for (const node of detached) {
    const entry = planned.get(node.id);
    if (entry === undefined) continue;
    pending.push({ parentPath: entry.parentPath, node: repathNode(node, childPath(entry.parentPath, node.name)) });
  }
  if (hasAdditions) {
    for (const [id, entry] of additions) {
      if (findNodeById(base, id) !== null) continue;
      pending.push({ parentPath: entry.parentPath, node: entry.node });
    }
  }
  if (pending.length === 0) return base === nodes ? nodes : base;

  const byParent = new Map();
  for (const item of pending) {
    const bucket = byParent.get(item.parentPath);
    if (bucket === undefined) byParent.set(item.parentPath, [item.node]);
    else bucket.push(item.node);
  }

  let inserted = 0;
  const walk = list =>
    list.map(node => {
      const children = Array.isArray(node.children) ? walk(node.children) : undefined;
      const extra = byParent.get(node.path);
      if (extra === undefined) return children === undefined ? node : { ...node, children };
      inserted += extra.length;
      return { ...node, children: [...(children ?? []), ...extra] };
    });
  const rebuilt = walk(base);
  const rootExtra = byParent.get('');
  if (rootExtra !== undefined) inserted += rootExtra.length;
  if (inserted === 0) return base;
  return rootExtra === undefined ? rebuilt : [...rebuilt, ...rootExtra];
}

/**
 * Drop pending changes the cloud listing has caught up with.
 * @param {Array<object>} nodes - tree as returned by the cloud, before patching.
 * @param {{ additions: Map<string, object>, removals: Set<string>, moves?: Map<string, object> }} patch - pending local changes, mutated in place.
 * @returns {{ droppedAdditions: number, droppedRemovals: number, droppedMoves: number }}
 */
export function pruneTreePatch(nodes, patch) {
  const result = { droppedAdditions: 0, droppedRemovals: 0, droppedMoves: 0 };
  if (patch === null || patch === undefined) return result;
  if (patch.additions instanceof Map) {
    for (const id of [...patch.additions.keys()]) {
      if (findNodeById(nodes, id) !== null) {
        patch.additions.delete(id);
        result.droppedAdditions += 1;
      }
    }
  }
  if (patch.removals instanceof Set) {
    for (const id of [...patch.removals]) {
      if (findNodeById(nodes, id) === null) {
        patch.removals.delete(id);
        result.droppedRemovals += 1;
      }
    }
  }
  if (patch.moves instanceof Map) {
    for (const [id, entry] of [...patch.moves]) {
      const node = findNodeById(nodes, id);
      if (node !== null && parentPathOf(node.path) === entry.parentPath) {
        patch.moves.delete(id);
        result.droppedMoves += 1;
      }
    }
  }
  return result;
}
