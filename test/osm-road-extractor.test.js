import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'

const execFileAsync = promisify(execFile)
const scriptPath = fileURLToPath(
  new URL('../scripts/update-rajshahi-roads.mjs', import.meta.url),
)

test('extractor streams, filters by polygon, deduplicates, and preserves OSM data', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'rajshahi-osm-test-'))
  const boundaryPath = path.join(directory, 'boundary.geojson')
  const outputPath = path.join(directory, 'roads.geojson')
  const metadataPath = path.join(directory, 'roads.metadata.json')
  const boundary = {
    type: 'Feature',
    properties: { name: 'Test boundary', source: 'Test authority' },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [0.02, 0],
          [0.02, 0.02],
          [0, 0.02],
          [0, 0],
        ],
        [
          [0.008, 0.008],
          [0.012, 0.008],
          [0.012, 0.012],
          [0.008, 0.012],
          [0.008, 0.008],
        ],
      ],
    },
  }
  await writeFile(boundaryPath, JSON.stringify(boundary))

  const ways = [
    {
      type: 'way',
      id: 101,
      version: 3,
      timestamp: '2026-10-01T10:00:00Z',
      changeset: 8001,
      uid: 19,
      user: 'mapper',
      tags: { highway: 'residential', name: 'Inside Road', surface: 'paved' },
      geometry: [
        { lat: 0.003, lon: 0.002 },
        { lat: 0.003, lon: 0.006 },
      ],
    },
    {
      type: 'way',
      id: 102,
      version: 7,
      timestamp: '2026-10-02T10:00:00Z',
      tags: { highway: 'trunk', ref: 'R-1' },
      geometry: [
        { lat: 0.015, lon: -0.005 },
        { lat: 0.015, lon: 0.025 },
      ],
    },
    {
      type: 'way',
      id: 103,
      tags: { highway: 'footway' },
      geometry: [
        { lat: 0.015, lon: 0.014 },
        { lat: 0.018, lon: 0.018 },
      ],
    },
    {
      type: 'way',
      id: 104,
      tags: { highway: 'service' },
      geometry: [
        { lat: 0.009, lon: 0.009 },
        { lat: 0.011, lon: 0.011 },
      ],
    },
    {
      type: 'way',
      id: 105,
      tags: { highway: 'secondary' },
      geometry: [
        { lat: 0.03, lon: 0.03 },
        { lat: 0.04, lon: 0.04 },
      ],
    },
  ]
  let requests = 0
  const server = createServer((request, response) => {
    requests += 1
    request.resume()
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          osm3s: { timestamp_osm_base: '2026-12-30T00:00:00Z' },
          elements: ways,
        }),
      )
    })
  })
  server.listen(0, '127.0.0.1')
  await new Promise((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })

  const address = server.address()
  await execFileAsync(process.execPath, [
    scriptPath,
    '--boundary',
    boundaryPath,
    '--output',
    outputPath,
    '--metadata',
    metadataPath,
    '--endpoint',
    `http://127.0.0.1:${address.port}/interpreter`,
    '--tile-size-km',
    '0.5',
    '--tile-buffer-m',
    '0',
    '--delay-ms',
    '0',
    '--timeout-seconds',
    '5',
    '--max-response-mb',
    '1',
  ])

  const collection = JSON.parse(await readFile(outputPath, 'utf8'))
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'))
  assert.ok(requests > 1, 'fixture should be extracted through multiple tiles')
  assert.deepEqual(
    collection.features.map((feature) => feature.id).sort(),
    ['way/101', 'way/102', 'way/103'],
  )

  const crossingWay = collection.features.find(
    (feature) => feature.id === 'way/102',
  )
  assert.deepEqual(crossingWay.geometry.coordinates, [
    [-0.005, 0.015],
    [0.025, 0.015],
  ])
  const insideWay = collection.features.find(
    (feature) => feature.id === 'way/101',
  )
  assert.equal(insideWay.properties.osm_id, 101)
  assert.equal(insideWay.properties.version, 3)
  assert.equal(insideWay.properties.changeset, 8001)
  assert.deepEqual(insideWay.properties.tags, ways[0].tags)
  assert.deepEqual(metadata.highwayCategoryCounts, {
    residential: 1,
    trunk: 1,
    footway: 1,
  })
  assert.deepEqual(metadata.osmBaseTimestamps, ['2026-12-30T00:00:00Z'])

  await execFileAsync(process.execPath, [
    scriptPath,
    '--boundary',
    boundaryPath,
    '--output',
    outputPath,
    '--metadata',
    metadataPath,
    '--endpoint',
    `http://127.0.0.1:${address.port}/interpreter`,
    '--tile-size-km',
    '0.5',
    '--tile-buffer-m',
    '0',
    '--delay-ms',
    '0',
    '--timeout-seconds',
    '5',
    '--max-response-mb',
    '1',
  ])
  const refreshed = JSON.parse(await readFile(outputPath, 'utf8'))
  assert.equal(refreshed.features.length, 3)
})
