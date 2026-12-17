import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyNameOverrides,
  applyTreePatch,
  childPath,
  parentPathOf,
  pruneNameOverrides,
  pruneTreePatch,
  remapAfterRename,
  renamePath,
} from '../src/paths.js'

const sampleTree = () => [
  {
    id: 'dir-docs',
    name: 'docs',
    type: 'folder',
    path: 'docs',
    children: [
      { id: 'a', name: 'a.md', type: 'file', path: 'docs/a.md' },
      { id: 'b', name: 'b.md', type: 'file', path: 'docs/b.md' },
    ],
  },
  { id: 'dir-archive', name: 'archive', type: 'folder', path: 'archive', children: [] },
]

test('childPath / renamePath / parentPathOf handle root and nested paths', () => {
  assert.equal(childPath('', 'a.md'), 'a.md')
  assert.equal(childPath('docs', 'a.md'), 'docs/a.md')
  assert.equal(renamePath('docs/a.md', 'b.md'), 'docs/b.md')
  assert.equal(renamePath('a.md', 'b.md'), 'b.md')
  assert.equal(parentPathOf('docs/a.md'), 'docs')
  assert.equal(parentPathOf('a.md'), '')
})

test('remapAfterRename moves expanded paths and selection for a folder rename', () => {
  const result = remapAfterRename(
    {
      expanded: { docs: true, 'docs/a.md': true, other: true },
      selection: { id: 'a', path: 'docs/a.md', name: 'a.md' },
    },
    { oldPath: 'docs', newPath: '资料', nodeId: 'dir-docs', newName: '资料' },
  )
  assert.deepEqual(result.expanded, { 资料: true, '资料/a.md': true, other: true })
  assert.deepEqual(result.selection, { id: 'a', path: '资料/a.md', name: 'a.md' })
})

test('remapAfterRename updates selection name only for the renamed node itself', () => {
  const result = remapAfterRename(
    {
      expanded: {},
      selection: { id: 'a', path: 'docs/a.md', name: 'a.md' },
    },
    { oldPath: 'docs/a.md', newPath: 'docs/title.md', nodeId: 'a', newName: 'title.md' },
  )
  assert.deepEqual(result.selection, { id: 'a', path: 'docs/title.md', name: 'title.md' })
})

test('applyNameOverrides rewrites names and descendant paths without mutating the input', () => {
  const tree = sampleTree()
  const overrides = new Map([['dir-docs', '资料']])
  const next = applyNameOverrides(tree, overrides)
  assert.equal(next[0].name, '资料')
  assert.equal(next[0].path, '资料')
  assert.equal(next[0].children[0].path, '资料/a.md')
  assert.equal(tree[0].name, 'docs')
  assert.equal(tree[0].children[0].path, 'docs/a.md')
})

test('pruneNameOverrides drops entries once the cloud listing agrees', () => {
  const overrides = new Map([['dir-docs', '资料'], ['a', 'old.md']])
  const dropped = pruneNameOverrides(
    [{ id: 'dir-docs', name: '资料', path: '资料', children: [{ id: 'a', name: 'a.md', path: '资料/a.md', children: [] }] }],
    overrides,
  )
  assert.equal(dropped, 1)
  assert.equal(overrides.has('dir-docs'), false)
  assert.equal(overrides.get('a'), 'old.md')
})

test('applyTreePatch inserts additions, removes subtrees, and moves nodes', () => {
  const tree = sampleTree()
  const patch = {
    additions: new Map([
      ['c', { parentPath: 'docs', node: { id: 'c', name: 'c.md', type: 'file', path: 'docs/c.md' } }],
    ]),
    removals: new Set(['a']),
    moves: new Map([['b', { parentPath: 'archive' }]]),
  }
  const next = applyTreePatch(tree, patch)
  assert.deepEqual(next[0].children.map(node => node.id), ['c'])
  assert.deepEqual(next[1].children.map(node => ({ id: node.id, path: node.path })), [
    { id: 'b', path: 'archive/b.md' },
  ])
})

test('applyTreePatch ignores invalid moves and pruneTreePatch cleans caught-up patches', () => {
  const tree = sampleTree()
  const patch = {
    additions: new Map([['c', { parentPath: 'docs', node: { id: 'c', name: 'c.md', type: 'file', path: 'docs/c.md' } }]]),
    removals: new Set(['a']),
    moves: new Map([['dir-docs', { parentPath: 'docs' }]]),
  }
  const patched = applyTreePatch(tree, patch)
  assert.equal(patched[0].id, 'dir-docs')
  assert.equal(patched[0].children.some(node => node.id === 'a'), false)

  const prune = {
    additions: new Map([['c', {}]]),
    removals: new Set(['a']),
    moves: new Map([['b', { parentPath: 'archive' }]]),
  }
  const result = pruneTreePatch(patched, prune)
  assert.deepEqual(result, { droppedAdditions: 1, droppedRemovals: 1, droppedMoves: 0 })
  assert.equal(prune.additions.size, 0)
  assert.equal(prune.removals.size, 0)
})
