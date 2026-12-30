#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
const DEFAULT_ENDPOINT = 'https://overpass-api.de/api/interpreter'
const DEFAULT_TILE_SIZE_KM = 3
const DEFAULT_TILE_BUFFER_METERS = 250
const DEFAULT_DELAY_MS = 1000
const DEFAULT_TIMEOUT_SECONDS = 180
const DEFAULT_MAX_RESPONSE_MB = 32
const MAX_TILES = 20000

function usage() {
  return `Usage:
  node scripts/update-rajshahi-roads.mjs --boundary <file.geojson> [options]

Required:
  --boundary <path>          Authoritative Polygon/MultiPolygon GeoJSON boundary

Options:
  --output <path>            Output GeoJSON (default: data/rajshahi-roads.geojson)
  --metadata <path>          Metadata sidecar (default: beside output)
  --boundary-name <name>     Name recorded in metadata
  --boundary-source <text>   Authority/document provenance recorded in metadata
  --endpoint <url>           Overpass API endpoint
  --tile-size-km <number>    Sequential query tile size (default: 3)
  --tile-buffer-m <number>   Query overlap around tiles (default: 250)
  --delay-ms <number>        Delay between requests (default: 1000)
  --timeout-seconds <number> Request timeout (default: 180)
  --max-response-mb <number> Per-tile response cap (default: 32)
  --contact <text>           Contact added to the request User-Agent
  --help                     Show this help

The script refreshes the local snapshot only when run. It is not imported by the
game and does not download OSM data during gameplay.`
}

function parseArguments(argv) {
  const options = {
    output: path.join(PROJECT_ROOT, 'data', 'rajshahi-roads.geojson'),
    endpoint: DEFAULT_ENDPOINT,
    tileSizeKm: DEFAULT_TILE_SIZE_KM,
    tileBufferMeters: DEFAULT_TILE_BUFFER_METERS,
    delayMs: DEFAULT_DELAY_MS,
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    maxResponseMb: DEFAULT_MAX_RESPONSE_MB,
  }
  const names = new Map([
    ['--boundary', 'boundary'],
    ['--output', 'output'],
    ['--metadata', 'metadata'],
    ['--boundary-name', 'boundaryName'],
    ['--boundary-source', 'boundarySource'],
    ['--endpoint', 'endpoint'],
    ['--tile-size-km', 'tileSizeKm'],
    ['--tile-buffer-m', 'tileBufferMeters'],
    ['--delay-ms', 'delayMs'],
    ['--timeout-seconds', 'timeoutSeconds'],
    ['--max-response-mb', 'maxResponseMb'],
    ['--contact', 'contact'],
  ])

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--help' || argument === '-h') {
      options.help = true
      continue
    }

    const name = names.get(argument)
    if (!name) throw new Error(`Unknown option: ${argument}`)
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${argument}`)
    }
    options[name] = value
    index += 1
  }

  if (options.help) return options
  if (!options.boundary) throw new Error('--boundary is required')

  for (const key of [
    'tileSizeKm',
    'tileBufferMeters',
    'delayMs',
    'timeoutSeconds',
    'maxResponseMb',
  ]) {
    options[key] = Number(options[key])
    if (!Number.isFinite(options[key]) || options[key] < 0) {
      throw new Error(`Invalid value for ${key}`)
    }
  }
  if (options.tileSizeKm < 0.5 || options.tileSizeKm > 20) {
    throw new Error('--tile-size-km must be between 0.5 and 20')
  }
  if (options.timeoutSeconds < 1 || options.maxResponseMb < 1) {
    throw new Error('Timeout and response cap must be at least 1')
  }

  options.boundary = path.resolve(options.boundary)
  options.output = path.resolve(options.output)
  options.metadata ??= options.output.replace(/\.[^.]+$/, '.metadata.json')
  options.metadata = path.resolve(options.metadata)
  if (options.output === options.metadata) {
    throw new Error('--output and --metadata must be different files')
  }

  const protectedPaths = [
    path.join(PROJECT_ROOT, 'src'),
    path.join(PROJECT_ROOT, 'public', 'map.json'),
  ]
  for (const target of [options.output, options.metadata]) {
    if (path.relative(options.boundary, target) === '') {
      throw new Error(`Output must not overwrite the boundary file: ${target}`)
    }
    for (const protectedPath of protectedPaths) {
      const relative = path.relative(protectedPath, target)
      if (
        relative === '' ||
        (!relative.startsWith('..') && !path.isAbsolute(relative))
      ) {
        throw new Error(`Refusing to overwrite driving-system file: ${target}`)
      }
    }
  }

  return options
}

function collectPolygons(document) {
  const geometries = []
  function collect(value) {
    if (!value) return
    if (value.type === 'FeatureCollection') {
      for (const feature of value.features ?? []) collect(feature)
    } else if (value.type === 'Feature') {
      collect(value.geometry)
    } else if (value.type === 'Polygon') {
      geometries.push(value.coordinates)
    } else if (value.type === 'MultiPolygon') {
      geometries.push(...value.coordinates)
    } else {
      throw new Error(
        `Boundary must contain Polygon or MultiPolygon geometry; got ${value.type}`,
      )
    }
  }
  collect(document)
  if (geometries.length === 0) {
    throw new Error('Boundary GeoJSON contains no polygon features')
  }

  return geometries.map((polygon, polygonIndex) => {
    if (!Array.isArray(polygon) || polygon.length === 0) {
      throw new Error(`Boundary polygon ${polygonIndex + 1} has no rings`)
    }
    return polygon.map((ring) => {
      if (!Array.isArray(ring) || ring.length < 4) {
        throw new Error(`Boundary polygon ${polygonIndex + 1} has an invalid ring`)
      }
      return ring.map((coordinate) => {
        const [lon, lat] = coordinate
        if (
          !Number.isFinite(lon) ||
          !Number.isFinite(lat) ||
          lon < -180 ||
          lon > 180 ||
          lat < -90 ||
          lat > 90
        ) {
          throw new Error('Boundary contains an invalid longitude/latitude')
        }
        return [lon, lat]
      })
    })
  })
}

function getBoundaryBounds(polygons) {
  const bounds = {
    minLon: Infinity,
    maxLon: -Infinity,
    minLat: Infinity,
    maxLat: -Infinity,
  }
  for (const polygon of polygons) {
    for (const ring of polygon) {
      for (const [lon, lat] of ring) {
        bounds.minLon = Math.min(bounds.minLon, lon)
        bounds.maxLon = Math.max(bounds.maxLon, lon)
        bounds.minLat = Math.min(bounds.minLat, lat)
        bounds.maxLat = Math.max(bounds.maxLat, lat)
      }
    }
  }
  return bounds
}

function pointOnSegment(point, start, end) {
  const cross =
    (point[0] - start[0]) * (end[1] - start[1]) -
    (point[1] - start[1]) * (end[0] - start[0])
  const scale = Math.max(
    1,
    Math.abs(end[0] - start[0]),
    Math.abs(end[1] - start[1]),
  )
  if (Math.abs(cross) > 1e-10 * scale) return false
  return (
    point[0] >= Math.min(start[0], end[0]) - 1e-10 &&
    point[0] <= Math.max(start[0], end[0]) + 1e-10 &&
    point[1] >= Math.min(start[1], end[1]) - 1e-10 &&
    point[1] <= Math.max(start[1], end[1]) + 1e-10
  )
}

function pointInRing(point, ring) {
  let inside = false
  for (
    let index = 0, previous = ring.length - 1;
    index < ring.length;
    previous = index, index += 1
  ) {
    const start = ring[previous]
    const end = ring[index]
    if (pointOnSegment(point, start, end)) return true
    if (
      (end[1] > point[1]) !== (start[1] > point[1]) &&
      point[0] <
        ((start[0] - end[0]) * (point[1] - end[1])) /
          (start[1] - end[1]) +
          end[0]
    ) {
      inside = !inside
    }
  }
  return inside
}

function pointInPolygon(point, polygon) {
  if (!pointInRing(point, polygon[0])) return false
  return !polygon.slice(1).some((hole) => pointInRing(point, hole))
}

function orientation(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) -
    (b[1] - a[1]) * (c[0] - a[0])
}

function segmentsIntersect(a, b, c, d) {
  const abC = orientation(a, b, c)
  const abD = orientation(a, b, d)
  const cdA = orientation(c, d, a)
  const cdB = orientation(c, d, b)
  if (
    ((abC > 1e-10 && abD < -1e-10) ||
      (abC < -1e-10 && abD > 1e-10)) &&
    ((cdA > 1e-10 && cdB < -1e-10) ||
      (cdA < -1e-10 && cdB > 1e-10))
  ) {
    return true
  }
  return (
    (Math.abs(abC) <= 1e-10 && pointOnSegment(c, a, b)) ||
    (Math.abs(abD) <= 1e-10 && pointOnSegment(d, a, b)) ||
    (Math.abs(cdA) <= 1e-10 && pointOnSegment(a, c, d)) ||
    (Math.abs(cdB) <= 1e-10 && pointOnSegment(b, c, d))
  )
}

function pointInBoundary(point, polygons) {
  return polygons.some((polygon) => pointInPolygon(point, polygon))
}

function lineIntersectsBoundary(line, polygons) {
  if (line.some((point) => pointInBoundary(point, polygons))) return true
  for (let index = 1; index < line.length; index += 1) {
    const start = line[index - 1]
    const end = line[index]
    for (const polygon of polygons) {
      for (const ring of polygon) {
        for (let edge = 0; edge < ring.length; edge += 1) {
          if (
            segmentsIntersect(
              start,
              end,
              ring[edge],
              ring[(edge + 1) % ring.length],
            )
          ) {
            return true
          }
        }
      }
    }
  }
  return false
}

function pointInRectangle(point, rectangle) {
  return (
    point[0] >= rectangle.west &&
    point[0] <= rectangle.east &&
    point[1] >= rectangle.south &&
    point[1] <= rectangle.north
  )
}

function rectangleIntersectsBoundary(rectangle, polygons) {
  const corners = [
    [rectangle.west, rectangle.south],
    [rectangle.east, rectangle.south],
    [rectangle.east, rectangle.north],
    [rectangle.west, rectangle.north],
  ]
  if (corners.some((corner) => pointInBoundary(corner, polygons))) return true

  const edges = corners.map((corner, index) => [
    corner,
    corners[(index + 1) % corners.length],
  ])
  for (const polygon of polygons) {
    for (const ring of polygon) {
      if (
        ring.some(
          (point) =>
            pointInRectangle(point, rectangle) &&
            pointInBoundary(point, polygons),
        )
      ) {
        return true
      }
      for (let index = 0; index < ring.length; index += 1) {
        const start = ring[index]
        const end = ring[(index + 1) % ring.length]
        if (edges.some(([a, b]) => segmentsIntersect(start, end, a, b))) {
          return true
        }
      }
    }
  }
  return false
}

function createTiles(bounds, polygons, options) {
  const latitudeStep = options.tileSizeKm / 111.32
  const middleLatitude = (bounds.minLat + bounds.maxLat) / 2
  const longitudeMetersPerDegree =
    111.32 * Math.max(Math.cos((middleLatitude * Math.PI) / 180), 0.01)
  const longitudeStep = options.tileSizeKm / longitudeMetersPerDegree
  const bufferLatitude = options.tileBufferMeters / 111320
  const bufferLongitude =
    options.tileBufferMeters /
    (111320 * Math.max(Math.cos((middleLatitude * Math.PI) / 180), 0.01))
  const rows = Math.max(
    1,
    Math.ceil((bounds.maxLat - bounds.minLat) / latitudeStep),
  )
  const columns = Math.max(
    1,
    Math.ceil((bounds.maxLon - bounds.minLon) / longitudeStep),
  )
  if (rows * columns > MAX_TILES) {
    throw new Error(
      `Boundary requires ${rows * columns} tiles; increase --tile-size-km`,
    )
  }

  const tiles = []
  for (let row = 0; row < rows; row += 1) {
    const south = bounds.minLat + row * latitudeStep
    const north = Math.min(bounds.maxLat, south + latitudeStep)
    for (let column = 0; column < columns; column += 1) {
      const west = bounds.minLon + column * longitudeStep
      const east = Math.min(bounds.maxLon, west + longitudeStep)
      const queryBounds = {
        south: Math.max(-90, south - bufferLatitude),
        west: Math.max(-180, west - bufferLongitude),
        north: Math.min(90, north + bufferLatitude),
        east: Math.min(180, east + bufferLongitude),
      }
      if (rectangleIntersectsBoundary(queryBounds, polygons)) {
        tiles.push(queryBounds)
      }
    }
  }
  return tiles
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

async function readBody(response, maxBytes) {
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    const error = new Error(
      `Overpass response exceeds ${Math.round(maxBytes / 1024 / 1024)} MB; reduce --tile-size-km`,
    )
    error.retryable = false
    throw error
  }
  if (!response.body) return ''

  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      const error = new Error(
        `Overpass response exceeds ${Math.round(maxBytes / 1024 / 1024)} MB; reduce --tile-size-km`,
      )
      error.retryable = false
      throw error
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

async function fetchTile(bounds, options, userAgent) {
  const query = [
    '[out:json][timeout:' + Math.ceil(options.timeoutSeconds) + '];',
    `way["highway"](${bounds.south.toFixed(7)},${bounds.west.toFixed(7)},${bounds.north.toFixed(7)},${bounds.east.toFixed(7)});`,
    'out meta geom;',
  ].join('\n')
  const maxBytes = options.maxResponseMb * 1024 * 1024

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort(),
      options.timeoutSeconds * 1000,
    )
    try {
      const response = await fetch(options.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': userAgent,
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      })
      const body = await readBody(
        response,
        response.ok ? maxBytes : Math.min(maxBytes, 1024 * 1024),
      )
      if (!response.ok) {
        const error = new Error(
          `Overpass returned HTTP ${response.status}: ${body.slice(0, 300)}`,
        )
        error.retryable = [429, 502, 503, 504].includes(response.status)
        const retryAfter = Number(response.headers.get('retry-after'))
        if (Number.isFinite(retryAfter)) error.retryAfter = retryAfter * 1000
        throw error
      }

      let data
      try {
        data = JSON.parse(body)
      } catch {
        const error = new Error('Overpass returned invalid JSON')
        error.retryable = false
        throw error
      }
      if (!Array.isArray(data.elements)) {
        const error = new Error(
          data.remark || 'Overpass response has no elements array',
        )
        error.retryable = false
        throw error
      }
      return data
    } catch (error) {
      const retryable = error.retryable !== false
      if (!retryable || attempt === 4) {
        throw new Error(`OSM tile request failed: ${error.message}`, {
          cause: error,
        })
      }
      const waitMs =
        error.retryAfter ?? Math.min(30000, 2000 * 2 ** attempt)
      console.warn(
        `Tile request failed (${error.message}); retrying in ${Math.ceil(waitMs / 1000)}s`,
      )
      await delay(waitMs)
    } finally {
      clearTimeout(timeout)
    }
  }
  throw new Error('OSM tile request exhausted retries')
}

function toFeature(way) {
  const properties = {
    osm_id: way.id,
    osm_type: way.type,
    version: way.version ?? null,
    timestamp: way.timestamp ?? null,
    changeset: way.changeset ?? null,
    uid: way.uid ?? null,
    user: way.user ?? null,
    tags: way.tags,
  }
  return {
    type: 'Feature',
    id: `${way.type}/${way.id}`,
    properties,
    geometry: {
      type: 'LineString',
      coordinates: way.geometry.map((point) => [point.lon, point.lat]),
    },
  }
}

function countRoadCategories(counts, tags) {
  const category = tags.highway
  counts[category] = (counts[category] ?? 0) + 1
}

async function writeChunk(stream, chunk) {
  await new Promise((resolve, reject) => {
    stream.write(chunk, (error) => (error ? reject(error) : resolve()))
  })
}

function deriveBoundaryMetadata(document, options, boundaryHash) {
  const documentProperties =
    document.type === 'Feature'
      ? document.properties
      : document.type === 'FeatureCollection'
        ? document.features?.find((feature) => feature.properties)?.properties
        : null
  return {
    boundaryName:
      options.boundaryName ??
      documentProperties?.name ??
      path.basename(options.boundary),
    boundarySource:
      options.boundarySource ??
      documentProperties?.source ??
      'User-supplied GeoJSON; verify authoritative provenance',
    boundaryFile: options.boundary,
    boundarySha256: boundaryHash,
  }
}

async function processDataset(options) {
  const boundaryBytes = await readFile(options.boundary)
  let boundaryDocument
  try {
    boundaryDocument = JSON.parse(boundaryBytes.toString('utf8'))
  } catch {
    throw new Error(`Boundary file is not valid JSON: ${options.boundary}`)
  }
  const polygons = collectPolygons(boundaryDocument)
  const bounds = getBoundaryBounds(polygons)
  const tiles = createTiles(bounds, polygons, options)
  if (tiles.length === 0) {
    throw new Error('Boundary produced no Overpass query tiles')
  }

  const outputDirectory = path.dirname(options.output)
  const metadataDirectory = path.dirname(options.metadata)
  await mkdir(outputDirectory, { recursive: true })
  await mkdir(metadataDirectory, { recursive: true })
  const temporaryOutput = `${options.output}.${process.pid}.tmp`
  const temporaryMetadata = `${options.metadata}.${process.pid}.tmp`
  const stream = createWriteStream(temporaryOutput, {
    encoding: 'utf8',
    flags: 'wx',
  })
  const seenWays = new Set()
  const categoryCounts = Object.create(null)
  const osmTimestamps = new Set()
  const boundaryHash = createHash('sha256')
    .update(boundaryBytes)
    .digest('hex')
  const boundaryMetadata = deriveBoundaryMetadata(
    boundaryDocument,
    options,
    boundaryHash,
  )
  const userAgent = options.contact
    ? `rajshahi-drive-osm-extractor/1.0 (${options.contact})`
    : 'rajshahi-drive-osm-extractor/1.0'
  let written = 0

  try {
    await writeChunk(
      stream,
      `{"type":"FeatureCollection","name":${JSON.stringify(boundaryMetadata.boundaryName)},"features":[`,
    )

    for (let index = 0; index < tiles.length; index += 1) {
      if (index > 0 && options.delayMs > 0) await delay(options.delayMs)
      const data = await fetchTile(tiles[index], options, userAgent)
      if (data.osm3s?.timestamp_osm_base) {
        osmTimestamps.add(data.osm3s.timestamp_osm_base)
      }

      let tileWays = 0
      for (const way of data.elements) {
        if (
          way.type !== 'way' ||
          way.tags?.highway === undefined ||
          !Array.isArray(way.geometry) ||
          way.geometry.length < 2 ||
          seenWays.has(way.id)
        ) {
          continue
        }
        seenWays.add(way.id)

        const line = way.geometry
          .filter(
            (point) =>
              Number.isFinite(point.lon) && Number.isFinite(point.lat),
          )
          .map((point) => [point.lon, point.lat])
        if (line.length < 2 || !lineIntersectsBoundary(line, polygons)) continue

        const feature = toFeature({
          ...way,
          geometry: way.geometry.filter(
            (point) =>
              Number.isFinite(point.lon) && Number.isFinite(point.lat),
          ),
        })
        if (written > 0) await writeChunk(stream, ',')
        await writeChunk(stream, JSON.stringify(feature))
        written += 1
        tileWays += 1
        countRoadCategories(categoryCounts, way.tags)
      }

      console.log(
        `[${index + 1}/${tiles.length}] ways in boundary: ${written} (+${tileWays})`,
      )
    }

    await writeChunk(stream, ']}')
    stream.end()
    await once(stream, 'finish')

    const metadata = {
      ...boundaryMetadata,
      generatedAt: new Date().toISOString(),
      source: 'OpenStreetMap via Overpass API',
      endpoint: options.endpoint,
      osmAttribution: '© OpenStreetMap contributors, ODbL 1.0',
      osmCopyrightUrl: 'https://www.openstreetmap.org/copyright',
      osmBaseTimestamps: [...osmTimestamps].sort(),
      query: 'All OSM ways with a highway tag; no highway-category filter',
      geometry: 'Original OSM way node coordinates in GeoJSON [longitude, latitude]',
      crossingWays: 'Full original way geometry is retained when it intersects the boundary',
      tileCount: tiles.length,
      tileSizeKm: options.tileSizeKm,
      tileBufferMeters: options.tileBufferMeters,
      wayCount: written,
      highwayCategoryCounts: categoryCounts,
      output: options.output,
    }
    await writeFile(
      temporaryMetadata,
      `${JSON.stringify(metadata, null, 2)}\n`,
      { flag: 'wx' },
    )
    await rename(temporaryOutput, options.output)
    await rename(temporaryMetadata, options.metadata)
    console.log(`Saved ${written} OSM road ways to ${options.output}`)
    console.log(`Metadata saved to ${options.metadata}`)
  } catch (error) {
    stream.destroy()
    await rm(temporaryOutput, { force: true }).catch(() => {})
    await rm(temporaryMetadata, { force: true }).catch(() => {})
    throw error
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }
  await processDataset(options)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
