import assert from 'node:assert/strict'
import test from 'node:test'
import { createBuildingCollisionIndex } from '../src/collision.js'

test('camera segments stop at building footprints with a clearance margin', () => {
  const index = createBuildingCollisionIndex([
    [
      { x: 4, z: -1 },
      { x: 6, z: -1 },
      { x: 6, z: 1 },
      { x: 4, z: 1 },
    ],
  ])

  assert.equal(
    index.blocksSegment({ x: 0, z: 0 }, { x: 10, z: 0 }),
    true,
  )
  assert.equal(
    index.blocksSegment({ x: 0, z: 2 }, { x: 10, z: 2 }),
    false,
  )
})
