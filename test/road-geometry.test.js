import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { ROAD_WIDTH_CONFIG } from '../config/road-widths.js'
import { getWorldBounds, toWorldPosition } from '../src/map.js'
import {
  buildRoadGeometry,
  getRoadWidth,
  ROAD_SURFACE_Y,
} from '../src/road-geometry.js'

const projectLocal = (point) => ({ x: point.lon, z: point.lat })

test('road widths report explicit, estimated, and fallback provenance', () => {
  assert.deepEqual(
    getRoadWidth({ highway: 'residential', width: '6.5 m' }),
    { width: 6.5, status: 'verified', source: 'OSM width tag' },
  )
  assert.deepEqual(
    getRoadWidth({ highway: 'secondary', 'width:carriageway': '600 cm' }),
    { width: 6, status: 'verified', source: 'OSM width:carriageway tag' },
  )
  assert.deepEqual(
    getRoadWidth({ highway: 'residential', est_width: '5 m' }),
    { width: 5, status: 'estimated', source: 'OSM est_width tag' },
  )
  assert.deepEqual(
    getRoadWidth({ highway: 'secondary', lanes: '2' }),
    {
      width: 6.4,
      status: 'estimated',
      source: 'OSM lanes × 3.20 m lane estimate',
    },
  )
  assert.deepEqual(
    getRoadWidth({ highway: 'residential' }),
    {
      width: 4,
      status: 'estimated',
      source: 'highway-class estimate: residential',
    },
  )
})

test('manual segment and way widths take precedence over OSM tags', () => {
  const config = {
    ...ROAD_WIDTH_CONFIG,
    manualOverrides: {
      ways: {
        '123': {
          widthMeters: 5.4,
          status: 'verified',
          source: 'field survey',
        },
      },
      segments: {
        '123': {
          '2': {
            widthMeters: 6.1,
            status: 'estimated',
            source: 'imagery estimate',
          },
        },
      },
    },
  }
  const tags = { highway: 'residential', width: '7 m' }

  assert.deepEqual(getRoadWidth(tags, 123, 2, config), {
    width: 6.1,
    status: 'estimated',
    source: 'manual: imagery estimate',
  })
  assert.deepEqual(getRoadWidth(tags, 123, 1, config), {
    width: 5.4,
    status: 'verified',
    source: 'manual: field survey',
  })
  assert.deepEqual(getRoadWidth(tags, 456, 1, config), {
    width: 7,
    status: 'verified',
    source: 'OSM width tag',
  })
})

test('segment overrides use original geometry indices and vary road mesh width', () => {
  const config = {
    ...ROAD_WIDTH_CONFIG,
    manualOverrides: {
      ways: {},
      segments: {
        '789': {
          '0': {
            widthMeters: 3,
            status: 'verified',
            source: 'survey A',
          },
          '2': {
            widthMeters: 7,
            status: 'verified',
            source: 'survey B',
          },
        },
      },
    },
  }
  const ways = [
    {
      id: 789,
      tags: { highway: 'residential' },
      geometry: [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 10 },
        { lat: 0, lon: 10 },
        { lat: 0, lon: 20 },
      ],
    },
  ]

  const result = buildRoadGeometry(ways, projectLocal, config)
  const road = result.roads[0]
  const positions = result.roadGeometry.getAttribute('position')

  assert.deepEqual(
    road.segmentWidths.map(({ segmentIndex, width, status }) => ({
      segmentIndex,
      width,
      status,
    })),
    [
      { segmentIndex: 0, width: 3, status: 'verified' },
      { segmentIndex: 2, width: 7, status: 'verified' },
    ],
  )
  assert.deepEqual(road.pointWidths, [3, 3, 5, 7, 7])
  assert.equal(road.widthStatus, 'verified')
  assert.equal(road.minWidth, 3)
  assert.equal(road.maxWidth, 7)
  assert.equal(positions.getZ(0), 1.5)
  assert.equal(positions.getZ(3), 1.5)
  assert.equal(positions.getZ(6), 1.5)
  assert.equal(positions.getZ(9), 2.5)
  assert.equal(positions.getZ(12), 2.5)
  assert.equal(positions.getZ(15), 3.5)
})

test('connected OSM ways share a constant-height intersection surface', () => {
  const ways = [
    {
      id: 101,
      tags: { highway: 'residential' },
      geometry: [
        { lat: 0, lon: -10 },
        { lat: 0, lon: 0 },
      ],
    },
    {
      id: 202,
      tags: { highway: 'secondary', width: '6 m' },
      geometry: [
        { lat: -10, lon: 0 },
        { lat: 0, lon: 0 },
        { lat: 10, lon: 0 },
      ],
    },
  ]

  const result = buildRoadGeometry(ways, projectLocal)
  const positions = result.roadGeometry.getAttribute('position')

  assert.equal(result.roads.length, 2)
  assert.equal(result.junctionCount, 1)
  assert.equal(result.roads[1].width, 6)
  assert.deepEqual(result.roads[0].points[0], { x: -10, z: 0 })
  for (let index = 0; index < positions.count; index += 1) {
    assert.ok(Number.isFinite(positions.getX(index)))
    assert.ok(Number.isFinite(positions.getZ(index)))
    assert.ok(Math.abs(positions.getY(index) - ROAD_SURFACE_Y) < 1e-6)
  }
})

test('road appearance adds attributed markings, raised edges, and paved shoulders', () => {
  const ways = [
    {
      id: 301,
      tags: { highway: 'primary' },
      geometry: [
        { lat: 0, lon: -20 },
        { lat: 0, lon: 0 },
        { lat: 0, lon: 20 },
      ],
    },
    {
      id: 302,
      tags: { highway: 'residential' },
      geometry: [
        { lat: -12, lon: 0 },
        { lat: 0, lon: 0 },
        { lat: 12, lon: 0 },
      ],
    },
    {
      id: 303,
      tags: {
        highway: 'primary',
        surface: 'concrete',
        oneway: 'yes',
        lanes: '2',
        'turn:lanes': 'left|through',
      },
      geometry: [
        { lat: 20, lon: 0 },
        { lat: 20, lon: 30 },
      ],
    },
  ]

  const result = buildRoadGeometry(ways, projectLocal)

  assert.equal(result.roads[0].width, 8)
  assert.ok(result.roadGeometries.asphalt)
  assert.ok(result.roadGeometries.concrete)
  assert.ok(result.whiteMarkingGeometry)
  assert.ok(result.yellowMarkingGeometry)
  assert.ok(result.stopLineGeometry)
  assert.ok(result.turnArrowGeometry)
  assert.ok(result.curbGeometry)
  assert.ok(result.sidewalkGeometry)
  assert.ok(result.shoulderGeometry)
})

test('raised road dividers require explicit OSM divider information', () => {
  const geometry = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 30 },
  ]
  const undivided = buildRoadGeometry(
    [
      {
        id: 401,
        tags: { highway: 'primary', width: '12 m', lanes: '4' },
        geometry,
      },
    ],
    projectLocal,
  )
  const divided = buildRoadGeometry(
    [
      {
        id: 402,
        tags: {
          highway: 'primary',
          width: '12 m',
          lanes: '4',
          divided: 'yes',
        },
        geometry,
      },
    ],
    projectLocal,
  )

  assert.equal(undivided.medianGeometry, null)
  assert.ok(divided.medianGeometry)
})

test('road-area index includes sidewalks and locally narrows around buildings', () => {
  const building = [
    { x: 14, z: 1.9 },
    { x: 24, z: 1.9 },
    { x: 24, z: 3 },
    { x: 14, z: 3 },
  ]
  const result = buildRoadGeometry(
    [
      {
        id: 501,
        tags: { highway: 'primary' },
        geometry: [
          { lat: 0, lon: 0 },
          { lat: 0, lon: 40 },
        ],
      },
    ],
    projectLocal,
    undefined,
    [building],
  )
  const road = result.roads[0]
  const narrowedIndex = road.points.findIndex((point) => point.x === 16)

  assert.equal(road.pointWidths[0], 8)
  assert.ok(road.pointWidths[narrowedIndex] >= 3.5)
  assert.ok(road.pointWidths[narrowedIndex] < 4)
  assert.equal(road.edgeWidths[narrowedIndex], 0)
  assert.ok(road.pointWidths[road.pointWidths.length - 1] > 7)
  assert.equal(result.conflictReport.initialBuildingOverlaps, 1)
  assert.equal(result.conflictReport.finalBuildingOverlaps, 0)
  assert.equal(result.roadAreaIndex.intersectsPolygon(building), false)
  assert.equal(
    result.roadAreaIndex.blocksPoint({ x: 0, z: 5.6 }),
    true,
  )
  assert.equal(
    result.roadAreaIndex.blocksPoint({ x: 0, z: 5.8 }),
    false,
  )
})

test('buildings still overlapping the 3.5 metre minimum road are reported for skipping', () => {
  const building = [
    { x: 14, z: 1.2 },
    { x: 24, z: 1.2 },
    { x: 24, z: 2 },
    { x: 14, z: 2 },
  ]
  const result = buildRoadGeometry(
    [
      {
        id: 502,
        tags: { highway: 'primary' },
        geometry: [
          { lat: 0, lon: 0 },
          { lat: 0, lon: 40 },
        ],
      },
    ],
    projectLocal,
    undefined,
    [building],
  )

  assert.ok(Math.min(...result.roads[0].pointWidths) >= 3.5)
  assert.equal(result.conflictReport.finalBuildingOverlaps, 1)
  assert.equal(result.overlappingBuildingRings.has(building), true)
})

test('ground bounds include every coordinate in the supplied OSM extract', async () => {
  const data = JSON.parse(
    await readFile(new URL('../public/map.json', import.meta.url), 'utf8'),
  )
  const bounds = getWorldBounds(data.elements)
  let roadCount = 0

  for (const element of data.elements) {
    if (!element.tags?.highway || !Array.isArray(element.geometry)) continue
    roadCount += 1
    for (const point of element.geometry) {
      const world = toWorldPosition(point)
      assert.ok(world.x >= bounds.minX && world.x <= bounds.maxX)
      assert.ok(world.z >= bounds.minZ && world.z <= bounds.maxZ)
    }
  }

  assert.equal(roadCount, 492)
})

test('all mapped highway ways produce finite road surface geometry', async () => {
  const data = JSON.parse(
    await readFile(new URL('../public/map.json', import.meta.url), 'utf8'),
  )
  const result = buildRoadGeometry(data.elements, toWorldPosition)

  assert.equal(result.roads.length, 492)
  assert.ok(result.junctionCount > 0)
  assert.ok(result.roadGeometry)
  for (const geometry of Object.values(result.roadGeometries)) {
    if (!geometry) continue
    const positions = geometry.getAttribute('position')
    assert.ok(positions.count > 0)
    for (let index = 0; index < positions.count; index += 1) {
      assert.ok(Number.isFinite(positions.getX(index)))
      assert.ok(Number.isFinite(positions.getY(index)))
      assert.ok(Number.isFinite(positions.getZ(index)))
      assert.ok(Math.abs(positions.getY(index) - ROAD_SURFACE_Y) < 1e-6)
    }
  }
})
