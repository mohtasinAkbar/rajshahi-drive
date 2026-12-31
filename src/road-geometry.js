import * as THREE from 'three'
import { ROAD_WIDTH_CONFIG } from '../config/road-widths.js'
import {
  createPolygonSpatialIndex,
  distanceSegmentToPolygon,
} from './collision.js'

export const ROAD_SURFACE_Y = 0.025
const ROAD_MARKING_Y = ROAD_SURFACE_Y + 0.018
const MIN_ROAD_WIDTH = 3.5
const MAX_ROAD_SAMPLE_LENGTH = 8

const ROAD_STYLES = {
  motorway: { color: 0x424748 },
  trunk: { color: 0x474c4e },
  primary: { color: 0x4b5051 },
  secondary: { color: 0x4f5455 },
  tertiary: { color: 0x525655 },
  unclassified: { color: 0x555955 },
  residential: { color: 0x555955 },
  living_street: { color: 0x585b57 },
  service: { color: 0x585b57 },
  track: { color: 0x5b5b54 },
  path: { color: 0x5b5b54 },
  steps: { color: 0x5b5b54 },
}

export const MAIN_ROADS = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
])

export function getRoadStyle(type) {
  if (ROAD_STYLES[type]) return ROAD_STYLES[type]
  if (type.endsWith('_link')) return { color: 0x4b5051 }
  return { color: 0x5b5b54 }
}

function parseWidthMeters(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const match = String(value)
    .trim()
    .match(/^(\d+(?:\.\d+)?)\s*(m|metres?|meters?|cm|ft|feet|')?$/i)
  if (!match) return null

  const amount = Number(match[1])
  const unit = (match[2] ?? 'm').toLowerCase()
  const width =
    unit === 'cm'
      ? amount / 100
      : unit === 'ft' || unit === 'feet' || unit === "'"
        ? amount * 0.3048
        : amount

  return Number.isFinite(width) && width >= 1 && width <= 80 ? width : null
}

function parseLaneCount(value) {
  const count = Number.parseFloat(value)
  return Number.isFinite(count) && count > 0 && count <= 20 ? count : null
}

function normalizeManualWidth(override, description) {
  if (!override) return null
  const width = parseWidthMeters(override.widthMeters)
  if (width === null) {
    throw new Error(`Invalid widthMeters in ${description}`)
  }
  if (!['verified', 'estimated'].includes(override.status)) {
    throw new Error(`Invalid status in ${description}; use verified or estimated`)
  }
  if (typeof override.source !== 'string' || override.source.trim() === '') {
    throw new Error(`A source is required in ${description}`)
  }
  return {
    width,
    status: override.status,
    source: `manual: ${override.source.trim()}`,
  }
}

export function getRoadWidth(
  tags = {},
  wayId,
  segmentIndex,
  config = ROAD_WIDTH_CONFIG,
) {
  const id = wayId === undefined ? null : String(wayId)
  if (id !== null && segmentIndex !== undefined) {
    const segmentOverride =
      config.manualOverrides?.segments?.[id]?.[String(segmentIndex)]
    const normalized = normalizeManualWidth(
      segmentOverride,
      `manualOverrides.segments.${id}.${segmentIndex}`,
    )
    if (normalized) return normalized
  }
  if (id !== null) {
    const wayOverride = config.manualOverrides?.ways?.[id]
    const normalized = normalizeManualWidth(
      wayOverride,
      `manualOverrides.ways.${id}`,
    )
    if (normalized) return normalized
  }

  for (const key of ['width', 'width:carriageway']) {
    const width = parseWidthMeters(tags[key])
    if (width !== null) {
      return { width, status: 'verified', source: `OSM ${key} tag` }
    }
  }

  const estimatedWidth = parseWidthMeters(tags.est_width)
  if (estimatedWidth !== null) {
    return {
      width: estimatedWidth,
      status: 'estimated',
      source: 'OSM est_width tag',
    }
  }

  const lanes =
    parseLaneCount(tags.lanes) ??
    (() => {
      const forward = parseLaneCount(tags['lanes:forward'])
      const backward = parseLaneCount(tags['lanes:backward'])
      return forward !== null || backward !== null
        ? (forward ?? 0) + (backward ?? 0)
        : null
    })()
  if (lanes !== null) {
    const laneWidth =
      config.laneEstimatesMeters[tags.highway] ??
      config.laneEstimatesMeters.default
    return {
      width: lanes * laneWidth,
      status: 'estimated',
      source: `OSM lanes × ${laneWidth.toFixed(2)} m lane estimate`,
    }
  }

  const type = tags.highway ?? ''
  const isLink = type.endsWith('_link')
  return {
    width:
      config.defaultEstimatesMeters[type] ??
      (isLink
        ? config.linkEstimateMeters
        : config.unknownEstimateMeters),
    status: 'estimated',
    source: `highway-class estimate: ${type || 'unknown'}`,
  }
}

function cleanPolyline(points) {
  const clean = []
  for (const point of points) {
    const previous = clean[clean.length - 1]
    if (
      !previous ||
      Math.hypot(point.x - previous.x, point.z - previous.z) > 0.001
    ) {
      clean.push(point)
    }
  }
  return clean
}

function getCleanRoadPoints(geometry, toWorldPosition) {
  const points = []
  const sourceIndices = []
  for (let index = 0; index < geometry.length; index += 1) {
    const point = toWorldPosition(geometry[index])
    const previous = points[points.length - 1]
    if (
      !previous ||
      Math.hypot(point.x - previous.x, point.z - previous.z) > 0.001
    ) {
      points.push(point)
      sourceIndices.push(index)
    }
  }
  return { points, sourceIndices }
}

function subdivideRoadPoints(points, sourceIndices) {
  const densePoints = [points[0]]
  const sourceSegmentIndices = []
  const sourceNodeIndices = new Set([0])

  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index]
    const end = points[index + 1]
    const length = Math.hypot(end.x - start.x, end.z - start.z)
    const steps = Math.max(1, Math.ceil(length / MAX_ROAD_SAMPLE_LENGTH))
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps
      densePoints.push({
        x: start.x + (end.x - start.x) * ratio,
        z: start.z + (end.z - start.z) * ratio,
      })
      sourceSegmentIndices.push(sourceIndices[index + 1] - 1)
      if (step === steps) sourceNodeIndices.add(densePoints.length - 1)
    }
  }

  return { points: densePoints, sourceSegmentIndices, sourceNodeIndices }
}

export function getRoadArea(road) {
  const roadHalfWidths = road.pointWidths.map((width) => width / 2)
  const edgeWidths =
    road.edgeWidths ?? road.points.map(() => 0)
  const footprintHalfWidths = roadHalfWidths.map(
    (halfWidth, index) => halfWidth + edgeWidths[index],
  )
  const roadSides = getRibbonSides(road.points, roadHalfWidths)
  const footprintSides = getRibbonSides(road.points, footprintHalfWidths)
  const polygons = []
  for (let index = 0; index < road.points.length - 1; index += 1) {
    polygons.push([
      footprintSides.left[index],
      footprintSides.left[index + 1],
      footprintSides.right[index + 1],
      footprintSides.right[index],
    ])
  }

  return {
    roadHalfWidths,
    edgeWidths,
    roadLeft: roadSides.left,
    roadRight: roadSides.right,
    left: footprintSides.left,
    right: footprintSides.right,
    polygon: [
      ...footprintSides.left,
      ...footprintSides.right.slice().reverse(),
    ],
    polygons,
  }
}

export function createRoadAreaIndex(roads, junctionAreas = []) {
  const roadAreas = roads.map((road) => getRoadArea(road))
  const polygons = [
    ...roadAreas.flatMap((area) => area.polygons),
    ...junctionAreas,
  ]
  const index = createPolygonSpatialIndex(polygons)
  const roadSurfacePolygons = [
    ...roadAreas.flatMap((area) =>
      area.roadLeft.slice(0, -1).map((left, segmentIndex) => [
        left,
        area.roadLeft[segmentIndex + 1],
        area.roadRight[segmentIndex + 1],
        area.roadRight[segmentIndex],
      ]),
    ),
    ...junctionAreas,
  ]
  const roadSurfaceIndex = createPolygonSpatialIndex(roadSurfacePolygons)

  return {
    roadAreas,
    intersectingPolygons: index.intersectingPolygons,
    intersectsPolygon: index.intersectsPolygon,
    roadSurfaceIndex: {
      containsPoint: roadSurfaceIndex.containsPoint,
      containsVehicleFootprint(center, heading, halfWidth, halfLength) {
        const cosine = Math.cos(heading)
        const sine = Math.sin(heading)
        const corners = [
          [-halfWidth, -halfLength],
          [halfWidth, -halfLength],
          [halfWidth, halfLength],
          [-halfWidth, halfLength],
        ].map(([x, z]) => ({
          x: center.x + cosine * x + sine * z,
          z: center.z - sine * x + cosine * z,
        }))

        for (let edge = 0; edge < corners.length; edge += 1) {
          const start = corners[edge]
          const end = corners[(edge + 1) % corners.length]
          const steps = Math.ceil(
            Math.hypot(end.x - start.x, end.z - start.z) / 0.3,
          )
          for (let step = 0; step <= steps; step += 1) {
            const ratio = step / Math.max(steps, 1)
            if (
              !roadSurfaceIndex.containsPoint({
                x: start.x + (end.x - start.x) * ratio,
                z: start.z + (end.z - start.z) * ratio,
              })
            ) {
              return false
            }
          }
        }
        return true
      },
    },
    blocksPoint(point, padding = 0) {
      const radius = Math.max(padding, 0.005)
      return index.intersectsPolygon([
        { x: point.x - radius, z: point.z - radius },
        { x: point.x + radius, z: point.z - radius },
        { x: point.x + radius, z: point.z + radius },
        { x: point.x - radius, z: point.z + radius },
      ])
    },
  }
}

function getRoadEdgeWidth(type) {
  if (MAIN_ROADS.has(type)) return 1.7
  if (['footway', 'cycleway', 'steps', 'path', 'track'].includes(type)) {
    return 0
  }
  return 0.36
}

function getRoadSegmentBounds(start, end, padding) {
  return {
    minX: Math.min(start.x, end.x) - padding,
    maxX: Math.max(start.x, end.x) + padding,
    minZ: Math.min(start.z, end.z) - padding,
    maxZ: Math.max(start.z, end.z) + padding,
  }
}

function updateRoadWidthMetrics(road) {
  let totalLength = 0
  let weightedWidth = 0
  let minimumWidth = Infinity
  let maximumWidth = 0
  for (let index = 0; index < road.points.length - 1; index += 1) {
    const start = road.points[index]
    const end = road.points[index + 1]
    const length = Math.hypot(end.x - start.x, end.z - start.z)
    totalLength += length
    weightedWidth +=
      length * (road.pointWidths[index] + road.pointWidths[index + 1]) / 2
    minimumWidth = Math.min(
      minimumWidth,
      road.pointWidths[index],
      road.pointWidths[index + 1],
    )
    maximumWidth = Math.max(
      maximumWidth,
      road.pointWidths[index],
      road.pointWidths[index + 1],
    )
  }
  road.width = totalLength > 0 ? weightedWidth / totalLength : 0
  road.minWidth = minimumWidth
  road.maxWidth = maximumWidth
}

function narrowRoadsForBuildings(roads, buildingRings) {
  const buildingIndex = createPolygonSpatialIndex(buildingRings)
  const initialOverlaps = new Set()
  const narrowedSegments = new Set()
  const narrowedRoads = new Set()

  for (const road of roads) {
    const originalRoad = {
      ...road,
      pointWidths: road.pointWidths.slice(),
      edgeWidths: road.edgeWidths.slice(),
    }
    const initialArea = getRoadArea(originalRoad)
    for (const polygon of initialArea.polygons) {
      for (const building of buildingIndex.intersectingPolygons(polygon)) {
        initialOverlaps.add(building.ring)
      }
    }

    for (let index = 0; index < road.points.length - 1; index += 1) {
      const start = road.points[index]
      const end = road.points[index + 1]
      const currentHalfWidth = Math.max(
        road.pointWidths[index] / 2 + road.edgeWidths[index],
        road.pointWidths[index + 1] / 2 + road.edgeWidths[index + 1],
      )
      const candidates = buildingIndex.queryBounds(
        getRoadSegmentBounds(start, end, currentHalfWidth + 0.05),
      )
      let availableHalfWidth = Infinity

      for (const building of candidates) {
        const distance = distanceSegmentToPolygon(
          start,
          end,
          building.ring,
        )
        if (distance < currentHalfWidth + 0.05) {
          availableHalfWidth = Math.min(
            availableHalfWidth,
            Math.max(0, distance - 0.05),
          )
        }
      }
      if (!Number.isFinite(availableHalfWidth)) continue

      for (const pointIndex of [index, index + 1]) {
        const previousWidth = road.pointWidths[pointIndex]
        const minimumWidth = Math.min(MIN_ROAD_WIDTH, previousWidth)
        const nextWidth = Math.max(
          minimumWidth,
          Math.min(previousWidth, availableHalfWidth * 2),
        )
        const nextEdgeWidth = Math.min(
          road.edgeWidths[pointIndex],
          Math.max(0, availableHalfWidth - nextWidth / 2),
        )
        if (
          nextWidth < previousWidth - 0.001 ||
          nextEdgeWidth < road.edgeWidths[pointIndex] - 0.001
        ) {
          road.pointWidths[pointIndex] = nextWidth
          road.edgeWidths[pointIndex] = nextEdgeWidth
          narrowedSegments.add(`${road.id}:${index}`)
          narrowedRoads.add(road.id)
        }
      }
    }
    updateRoadWidthMetrics(road)
  }

  return {
    initialBuildingOverlaps: initialOverlaps.size,
    narrowedRoads: narrowedRoads.size,
    narrowedRoadSegments: narrowedSegments.size,
    buildingIndex,
  }
}

function getUnitNormal(start, end) {
  const dx = end.x - start.x
  const dz = end.z - start.z
  const length = Math.hypot(dx, dz)
  return length > 0 ? { x: -dz / length, z: dx / length } : { x: 0, z: 0 }
}

function getRibbonSides(points, halfWidths, centerOffsets = 0) {
  if (points.length < 2) return { left: [], right: [] }

  const segmentNormals = []
  for (let index = 0; index < points.length - 1; index += 1) {
    segmentNormals.push(getUnitNormal(points[index], points[index + 1]))
  }

  const left = []
  const right = []
  for (let index = 0; index < points.length; index += 1) {
    const previousNormal = segmentNormals[Math.max(0, index - 1)]
    const nextNormal = segmentNormals[Math.min(index, segmentNormals.length - 1)]
    let miterX = previousNormal.x + nextNormal.x
    let miterZ = previousNormal.z + nextNormal.z
    const miterLength = Math.hypot(miterX, miterZ)

    if (miterLength < 0.001) {
      miterX = nextNormal.x
      miterZ = nextNormal.z
    } else {
      miterX /= miterLength
      miterZ /= miterLength
    }

    const halfWidth = Array.isArray(halfWidths)
      ? halfWidths[index]
      : halfWidths
    const centerOffset = Array.isArray(centerOffsets)
      ? centerOffsets[index]
      : centerOffsets
    const denominator = Math.max(
      0.35,
      Math.abs(miterX * nextNormal.x + miterZ * nextNormal.z),
    )
    const miterLimit = Math.max(halfWidth + Math.abs(centerOffset), 1) * 2
    const point = points[index]
    const leftOffset =
      Math.min(
        miterLimit,
        Math.abs(centerOffset + halfWidth) / denominator,
      ) * Math.sign(centerOffset + halfWidth)
    const rightOffset =
      Math.min(
        miterLimit,
        Math.abs(centerOffset - halfWidth) / denominator,
      ) * Math.sign(centerOffset - halfWidth)

    left.push({
      x: point.x + miterX * leftOffset,
      z: point.z + miterZ * leftOffset,
    })
    right.push({
      x: point.x + miterX * rightOffset,
      z: point.z + rightOffset * miterZ,
    })
  }

  return { left, right }
}

function appendVertex(vertices, colors, point, y, color) {
  vertices.push(point.x, y, point.z)
  if (colors && color) colors.push(color.r, color.g, color.b)
}

function appendRibbon(
  vertices,
  points,
  halfWidth,
  y,
  centerOffset = 0,
  colors = null,
  color = null,
) {
  if (points.length < 2) return
  const { left, right } = getRibbonSides(points, halfWidth, centerOffset)

  appendRibbonFromSides(vertices, points, left, right, y, colors, color)
}

function appendRibbonFromSides(
  vertices,
  points,
  left,
  right,
  y,
  colors = null,
  color = null,
) {
  for (let index = 0; index < points.length - 1; index += 1) {
    const leftStart = left[index]
    const rightStart = right[index]
    const leftEnd = left[index + 1]
    const rightEnd = right[index + 1]
    appendVertex(vertices, colors, leftStart, y, color)
    appendVertex(vertices, colors, leftEnd, y, color)
    appendVertex(vertices, colors, rightStart, y, color)
    appendVertex(vertices, colors, leftEnd, y, color)
    appendVertex(vertices, colors, rightEnd, y, color)
    appendVertex(vertices, colors, rightStart, y, color)
  }
}

function appendTriangle(vertices, colors, center, first, second, y, color) {
  const winding =
    (first.x - center.x) * (second.z - center.z) -
    (first.z - center.z) * (second.x - center.x)
  const [a, b] = winding > 0 ? [second, first] : [first, second]
  appendVertex(vertices, colors, center, y, color)
  appendVertex(vertices, colors, a, y, color)
  appendVertex(vertices, colors, b, y, color)
}

function createConvexHull(points) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.z - b.z)
  const unique = sorted.filter(
    (point, index) =>
      index === 0 ||
      Math.hypot(point.x - sorted[index - 1].x, point.z - sorted[index - 1].z) >
        0.001,
  )
  if (unique.length < 3) return unique

  const cross = (origin, first, second) =>
    (first.x - origin.x) * (second.z - origin.z) -
    (first.z - origin.z) * (second.x - origin.x)
  const lower = []
  for (const point of unique) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0
    ) {
      lower.pop()
    }
    lower.push(point)
  }
  const upper = []
  for (let index = unique.length - 1; index >= 0; index -= 1) {
    const point = unique[index]
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0
    ) {
      upper.pop()
    }
    upper.push(point)
  }
  lower.pop()
  upper.pop()
  return lower.concat(upper)
}

function createPositionGeometry(positions, uvScale = 0.34, colors = null) {
  if (positions.length === 0) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(positions, 3),
  )
  const uvs = []
  for (let index = 0; index < positions.length; index += 3) {
    uvs.push(positions[index] * uvScale, positions[index + 2] * uvScale)
  }
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  if (colors) {
    geometry.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(colors, 3),
    )
  }
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

function pointAtDistance(points, distance) {
  let remaining = distance
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]
    const end = points[index]
    const length = Math.hypot(end.x - start.x, end.z - start.z)
    if (remaining <= length) {
      const ratio = length === 0 ? 0 : remaining / length
      return {
        x: start.x + (end.x - start.x) * ratio,
        z: start.z + (end.z - start.z) * ratio,
        directionX: length === 0 ? 0 : (end.x - start.x) / length,
        directionZ: length === 0 ? 0 : (end.z - start.z) / length,
      }
    }
    remaining -= length
  }
  const end = points[points.length - 1]
  const start = points[points.length - 2]
  const length = Math.hypot(end.x - start.x, end.z - start.z)
  return {
    x: end.x,
    z: end.z,
    directionX: length === 0 ? 0 : (end.x - start.x) / length,
    directionZ: length === 0 ? 0 : (end.z - start.z) / length,
  }
}

function roadLength(points) {
  return points.slice(1).reduce((total, point, index) => {
    const previous = points[index]
    return total + Math.hypot(point.x - previous.x, point.z - previous.z)
  }, 0)
}

function roadPointAtDistance(road, distance) {
  let remaining = distance
  for (let index = 1; index < road.points.length; index += 1) {
    const start = road.points[index - 1]
    const end = road.points[index]
    const length = Math.hypot(end.x - start.x, end.z - start.z)
    if (remaining <= length || index === road.points.length - 1) {
      const ratio = length > 0 ? Math.min(1, remaining / length) : 0
      return {
        point: {
          x: start.x + (end.x - start.x) * ratio,
          z: start.z + (end.z - start.z) * ratio,
        },
        width:
          road.pointWidths[index - 1] +
          (road.pointWidths[index] - road.pointWidths[index - 1]) * ratio,
        edgeWidth:
          road.edgeWidths[index - 1] +
          (road.edgeWidths[index] - road.edgeWidths[index - 1]) * ratio,
      }
    }
    remaining -= length
  }

  const endIndex = road.points.length - 1
  return {
    point: road.points[endIndex],
    width: road.pointWidths[endIndex],
    edgeWidth: road.edgeWidths[endIndex],
  }
}

function sliceRoad(road, startDistance, endDistance) {
  const start = roadPointAtDistance(road, startDistance)
  const end = roadPointAtDistance(road, endDistance)
  const points = [start.point]
  const pointWidths = [start.width]
  const edgeWidths = [start.edgeWidth]
  let traveled = 0

  for (let index = 1; index < road.points.length - 1; index += 1) {
    const previous = road.points[index - 1]
    const current = road.points[index]
    traveled += Math.hypot(current.x - previous.x, current.z - previous.z)
    if (traveled <= startDistance || traveled >= endDistance) continue
    points.push(current)
    pointWidths.push(road.pointWidths[index])
    edgeWidths.push(road.edgeWidths[index])
  }

  points.push(end.point)
  pointWidths.push(end.width)
  edgeWidths.push(end.edgeWidth)
  return { ...road, points, pointWidths, edgeWidths }
}

function getRoadFeatureParts(road) {
  const length = roadLength(road.points)
  const gaps = (road.junctionGaps ?? [])
    .map(({ station, radius }) => ({
      start: Math.max(0, station - radius),
      end: Math.min(length, station + radius),
    }))
    .sort((first, second) => first.start - second.start)
  const mergedGaps = []
  for (const gap of gaps) {
    const previous = mergedGaps[mergedGaps.length - 1]
    if (previous && gap.start <= previous.end) {
      previous.end = Math.max(previous.end, gap.end)
    } else {
      mergedGaps.push({ ...gap })
    }
  }

  const parts = []
  let start = 0
  for (const gap of mergedGaps) {
    if (gap.start - start > 0.1) {
      parts.push(sliceRoad(road, start, gap.start))
    }
    start = gap.end
  }
  if (length - start > 0.1) parts.push(sliceRoad(road, start, length))
  return parts
}

function appendCenterDashes(vertices, points, y, centerOffset = 0) {
  let totalLength = 0
  for (let index = 1; index < points.length; index += 1) {
    totalLength += Math.hypot(
      points[index].x - points[index - 1].x,
      points[index].z - points[index - 1].z,
    )
  }

  for (let start = 1.5; start < totalLength; start += 8) {
    const dashEnd = Math.min(start + 3.5, totalLength)
    const dash = cleanPolyline([
      pointAtDistance(points, start),
      pointAtDistance(points, dashEnd),
    ])
    appendRibbon(vertices, dash, 0.07, y, centerOffset)
  }
}

function appendVerticalStrip(
  vertices,
  points,
  bottomY,
  topY,
  segmentWidths = null,
) {
  for (let index = 0; index < points.length - 1; index += 1) {
    if (
      segmentWidths &&
      Math.max(segmentWidths[index], segmentWidths[index + 1]) <= 0.001
    ) {
      continue
    }
    const start = points[index]
    const end = points[index + 1]
    vertices.push(
      start.x,
      bottomY,
      start.z,
      end.x,
      bottomY,
      end.z,
      start.x,
      topY,
      start.z,
      end.x,
      bottomY,
      end.z,
      end.x,
      topY,
      end.z,
      start.x,
      topY,
      start.z,
    )
  }
}

function getRoadSurfaceType(tags) {
  const surface = tags.surface?.toLowerCase()
  if (surface === 'concrete' || surface === 'concrete:plates') return 'concrete'
  if (surface === 'paving_stones' || surface === 'sett') return 'paving'
  if (
    surface === 'ground' ||
    surface === 'dirt' ||
    surface === 'earth' ||
    surface === 'gravel' ||
    surface === 'compacted' ||
    surface === 'fine_gravel'
  ) {
    return 'earth'
  }
  return 'asphalt'
}

function getRoadColor(type, surface) {
  if (surface === 'concrete') return new THREE.Color(0xc8c8bf)
  if (surface === 'paving') return new THREE.Color(0xbab5a8)
  if (surface === 'earth') return new THREE.Color(0x999181)
  return new THREE.Color(getRoadStyle(type).color)
}

function appendRoadArrow(
  vertices,
  center,
  directionX,
  directionZ,
  across,
  y,
  turn,
) {
  const normalX = -directionZ
  const normalZ = directionX
  const toWorld = ([along, lateral]) => ({
    x: center.x + directionX * along + normalX * (across + lateral),
    z: center.z + directionZ * along + normalZ * (across + lateral),
  })
  const stroke = (path) =>
    appendRibbon(vertices, path.map(toWorld), 0.055, y)
  const arrows = {
    through: [
      [[-0.8, 0], [0.85, 0]],
      [[0.15, 0.42], [0.85, 0], [0.15, -0.42]],
    ],
    left: [
      [[-0.9, 0], [0.18, 0], [0.18, 0.48]],
      [[-0.22, 0.48], [0.18, 0.48], [0.18, 0.88]],
    ],
    right: [
      [[-0.9, 0], [0.18, 0], [0.18, -0.48]],
      [[-0.22, -0.48], [0.18, -0.48], [0.18, -0.88]],
    ],
  }
  for (const path of arrows[turn]) stroke(path)
}

function appendTaggedTurnArrows(vertices, road, y) {
  const tags = road.tags
  const flow = tags.oneway === '-1' ? -1 : 1
  const laneTag =
    flow < 0
      ? tags['turn:lanes:backward'] ?? tags['turn:lanes']
      : tags['turn:lanes:forward'] ?? tags['turn:lanes']
  if (!laneTag) return

  const laneTurns = laneTag.split('|').map((turns) => turns.split(';'))
  const laneCount = Math.max(
    1,
    Math.round(parseLaneCount(tags.lanes) ?? laneTurns.length),
  )
  const laneWidth = road.width / laneCount
  const distanceToEnd = 8
  const totalLength = road.points.slice(1).reduce((total, point, index) => {
    const previous = road.points[index]
    return total + Math.hypot(point.x - previous.x, point.z - previous.z)
  }, 0)
  if (totalLength < distanceToEnd + 2) return

  const sample = pointAtDistance(
    road.points,
    flow > 0 ? totalLength - distanceToEnd : distanceToEnd,
  )
  const directionX = sample.directionX * flow
  const directionZ = sample.directionZ * flow
  if (laneTurns.length > laneCount) return

  for (let lane = 0; lane < laneTurns.length; lane += 1) {
    const across = road.width / 2 - laneWidth * (lane + 0.5)
    if (laneTurns[lane].length !== 1) continue
    const turn = laneTurns[lane][0]
    const arrowDirection =
      turn === 'through' || turn === 'straight'
        ? 'through'
        : ['left', 'slight_left', 'sharp_left'].includes(turn)
          ? 'left'
          : ['right', 'slight_right', 'sharp_right'].includes(turn)
            ? 'right'
            : null
    if (!arrowDirection) continue
    appendRoadArrow(
      vertices,
      sample,
      directionX,
      directionZ,
      across,
      y,
      arrowDirection,
    )
  }
}

function addLineSegments(vertices, points, y) {
  for (let index = 1; index < points.length; index += 1) {
    vertices.push(
      points[index - 1].x,
      y,
      points[index - 1].z,
      points[index].x,
      y,
      points[index].z,
    )
  }
}

function getNodeKey(point) {
  return `${Math.round(point.x * 100)},${Math.round(point.z * 100)}`
}

function addNodeArm(node, point, neighbor, road, segmentIndex, pointIndex) {
  const directionX = neighbor.x - point.x
  const directionZ = neighbor.z - point.z
  const length = Math.hypot(directionX, directionZ)
  if (length <= 0.001) return
  node.arms.push({
    directionX: directionX / length,
    directionZ: directionZ / length,
    road,
    segmentIndex,
    pointIndex,
    wayId: road.id,
  })
}

function getRoadStation(road, pointIndex) {
  let station = 0
  for (let index = 1; index <= pointIndex; index += 1) {
    station += Math.hypot(
      road.points[index].x - road.points[index - 1].x,
      road.points[index].z - road.points[index - 1].z,
    )
  }
  return station
}

function configureJunctionFeatures(nodes) {
  const crossings = []

  for (const node of nodes.values()) {
    if (node.roads.size < 2) continue
    const entries = [...node.roads.values()].map((road) => {
      const pointIndex = road.points.findIndex(
        (point) => getNodeKey(point) === getNodeKey(node.point),
      )
      const before = road.points[Math.max(0, pointIndex - 1)]
      const after = road.points[Math.min(road.points.length - 1, pointIndex + 1)]
      const dx = after.x - before.x
      const dz = after.z - before.z
      const length = Math.hypot(dx, dz)
      return {
        road,
        pointIndex,
        station: getRoadStation(road, pointIndex),
        directionX: length > 0 ? dx / length : 0,
        directionZ: length > 0 ? dz / length : 0,
      }
    })

    for (const entry of entries) {
      const { road } = entry
      if (!MAIN_ROADS.has(road.type)) continue
      const crossingRoads = entries.filter(
        (other) =>
          other.road.id !== road.id &&
          Math.abs(
            entry.directionX * other.directionX +
              entry.directionZ * other.directionZ,
          ) < 0.82,
      )
      if (crossingRoads.length === 0) continue

      const junctionRadius = Math.max(
        3.2,
        ...crossingRoads.map(
          ({ road: other }) =>
            other.pointWidths[other.points.findIndex(
              (point) => getNodeKey(point) === getNodeKey(node.point),
            )] / 2 +
            2.2,
        ),
      )
      road.junctionGaps ??= []
      road.junctionGaps.push({
        station: entry.station,
        radius: junctionRadius,
        node: node.point,
      })

      for (const approach of [-1, 1]) {
        const crossingDistance = entry.station + approach * (junctionRadius + 1.45)
        const roadLengthMeters = roadLength(road.points)
        if (crossingDistance < 0 || crossingDistance > roadLengthMeters) continue
        const sample = pointAtDistance(road.points, crossingDistance)
        const widthAtCrossing = roadPointAtDistance(
          road,
          crossingDistance,
        ).width
        const acrossX = -sample.directionZ
        const acrossZ = sample.directionX
        const crossing = {
          x: sample.x,
          z: sample.z,
          directionX: sample.directionX,
          directionZ: sample.directionZ,
          acrossX,
          acrossZ,
          width: widthAtCrossing,
          approach,
          roadId: road.id,
          node: node.point,
          sidewalkOffset:
            widthAtCrossing / 2 +
            roadPointAtDistance(road, crossingDistance).edgeWidth / 2,
        }
        crossings.push(crossing)
      }
    }
  }

  return crossings
}

export function buildRoadGeometry(
  elements,
  toWorldPosition,
  config = ROAD_WIDTH_CONFIG,
  buildingRings = [],
) {
  const roadSurfaces = {
    asphalt: { vertices: [], colors: [] },
    concrete: { vertices: [], colors: [] },
    paving: { vertices: [], colors: [] },
    earth: { vertices: [], colors: [] },
  }
  const sidewalkVertices = []
  const curbVertices = []
  const whiteMarkingVertices = []
  const yellowMarkingVertices = []
  const stopLineVertices = []
  const turnArrowVertices = []
  const shoulderVertices = []
  const medianVertices = []
  const walkwayPaths = []
  const nodes = new Map()
  const roads = []

  for (const way of elements) {
    if (!way.tags?.highway || !Array.isArray(way.geometry)) continue
    const cleaned = getCleanRoadPoints(
      way.geometry,
      toWorldPosition,
    )
    const { points, sourceSegmentIndices, sourceNodeIndices } =
      subdivideRoadPoints(cleaned.points, cleaned.sourceIndices)
    if (points.length < 2) continue

    const type = way.tags.highway
    const surfaceType = getRoadSurfaceType(way.tags)
    const id = String(way.id ?? `road-${roads.length}`)
    const segmentWidths = []
    for (const sourceSegmentIndex of sourceSegmentIndices) {
      segmentWidths.push({
        segmentIndex: sourceSegmentIndex,
        ...getRoadWidth(way.tags, id, sourceSegmentIndex, config),
      })
    }
    const sourceSegmentWidths = [
      ...new Map(
        segmentWidths.map((segment) => [segment.segmentIndex, segment]),
      ).values(),
    ]
    const pointWidths = points.map((point, index) => {
      if (index === 0) return segmentWidths[0].width
      if (index === points.length - 1) {
        return segmentWidths[segmentWidths.length - 1].width
      }
      return (segmentWidths[index - 1].width + segmentWidths[index].width) / 2
    })
    const color = getRoadColor(type, surfaceType)
    const road = {
      id,
      type,
      tags: way.tags,
      points,
      surfaceType,
      width: 0,
      minWidth: 0,
      maxWidth: 0,
      widthStatus:
        new Set(sourceSegmentWidths.map((segment) => segment.status)).size === 1
          ? sourceSegmentWidths[0].status
          : 'mixed',
      widthSource:
        new Set(sourceSegmentWidths.map((segment) => segment.source)).size === 1
          ? sourceSegmentWidths[0].source
          : 'mixed sources',
      segmentWidths: sourceSegmentWidths,
      renderSegmentWidths: segmentWidths,
      pointWidths,
      edgeWidths: points.map(() => getRoadEdgeWidth(type)),
      color,
    }
    updateRoadWidthMetrics(road)
    roads.push(road)

    for (let index = 0; index < points.length; index += 1) {
      if (!sourceNodeIndices.has(index)) continue
      const point = points[index]
      const key = getNodeKey(point)
      const node = nodes.get(key) ?? {
        point,
        roads: new Map(),
        arms: [],
        boundaryPoints: [],
      }
      node.roads.set(road.id, road)
      if (index > 0) {
        addNodeArm(
          node,
          point,
          points[index - 1],
          road,
          index - 1,
          index,
        )
      }
      if (index < points.length - 1) {
        addNodeArm(
          node,
          point,
          points[index + 1],
          road,
          index,
          index,
        )
      }
      nodes.set(key, node)
    }
  }

  const conflictReport = narrowRoadsForBuildings(roads, buildingRings)
  for (const road of roads) road.area = getRoadArea(road)
  const crossings = configureJunctionFeatures(nodes)

  for (const road of roads) {
    const surface = roadSurfaces[road.surfaceType]
    appendRibbonFromSides(
      surface.vertices,
      road.points,
      road.area.roadLeft,
      road.area.roadRight,
      ROAD_SURFACE_Y,
      surface.colors,
      road.color,
    )

    for (const part of getRoadFeatureParts(road)) {
      const { points, pointWidths, edgeWidths, tags, type } = part
      const area = getRoadArea(part)
      if (MAIN_ROADS.has(type)) {
        const sidewalkY = 0.235
        const curbWidth = 0.16
        if (edgeWidths.some((width) => width > 0.001)) {
          for (const [inner, outer] of [
            [area.roadLeft, area.left],
            [area.roadRight, area.right],
          ]) {
            walkwayPaths.push({
              points: inner.map((point, index) => ({
                x: (point.x + outer[index].x) / 2,
                z: (point.z + outer[index].z) / 2,
              })),
            })
          }
          appendRibbon(
            sidewalkVertices,
            points,
            edgeWidths.map((width) => width / 2),
            sidewalkY,
            area.roadHalfWidths.map((width) => -width - 0.85),
          )
          appendRibbon(
            sidewalkVertices,
            points,
            edgeWidths.map((width) => width / 2),
            sidewalkY,
            area.roadHalfWidths.map((width) => width + 0.85),
          )
          appendVerticalStrip(
            curbVertices,
            area.roadLeft,
            ROAD_SURFACE_Y,
            sidewalkY,
            edgeWidths,
          )
          appendVerticalStrip(
            curbVertices,
            area.roadRight,
            ROAD_SURFACE_Y,
            sidewalkY,
            edgeWidths,
          )
          const curbWidths = edgeWidths.map((width) =>
            Math.min(width, curbWidth),
          )
          for (const side of [-1, 1]) {
            appendRibbon(
              curbVertices,
              points,
              curbWidths.map((width) => width / 2),
              sidewalkY + 0.01,
              curbWidths.map(
                (width, index) =>
                  side * (area.roadHalfWidths[index] + width / 2),
              ),
            )
          }
        }

        for (const side of [-1, 1]) {
          appendRibbon(
            whiteMarkingVertices,
            points,
            0.055,
            ROAD_MARKING_Y,
            pointWidths.map((pointWidth) => side * (pointWidth / 2 - 0.15)),
          )
        }

        const oneWay =
          tags.oneway === 'yes' ||
          tags.oneway === '1' ||
          tags.oneway === '-1'
        const lanes = Math.round(parseLaneCount(tags.lanes) ?? 0)
        if (!oneWay && (part.width >= 6 || lanes >= 2)) {
          appendCenterDashes(yellowMarkingVertices, points, ROAD_MARKING_Y)
        }
        if (oneWay && lanes >= 2) {
          for (let lane = 1; lane < lanes; lane += 1) {
            appendCenterDashes(
              whiteMarkingVertices,
              points,
              ROAD_MARKING_Y,
              part.width / 2 - (part.width * lane) / lanes,
            )
          }
        } else if (!oneWay && lanes >= 4) {
          for (let lane = 1; lane < lanes; lane += 1) {
            if (lanes % 2 === 0 && lane === lanes / 2) continue
            appendCenterDashes(
              whiteMarkingVertices,
              points,
              ROAD_MARKING_Y,
              part.width / 2 - (part.width * lane) / lanes,
            )
          }
        }

        if (
          part.maxWidth >= 10 &&
          (tags.dual_carriageway === 'yes' ||
            tags.divided === 'yes' ||
            tags.median === 'yes')
        ) {
          appendRibbon(medianVertices, points, 0.46, 0.28)
          const medianSides = getRibbonSides(points, 0.46)
          appendVerticalStrip(
            medianVertices,
            medianSides.left,
            ROAD_SURFACE_Y,
            0.28,
          )
          appendVerticalStrip(
            medianVertices,
            medianSides.right,
            ROAD_SURFACE_Y,
            0.28,
          )
        }
      } else if (edgeWidths.some((width) => width > 0.001)) {
        appendRibbonFromSides(
          shoulderVertices,
          points,
          area.left,
          area.roadLeft,
          0.015,
        )
        appendRibbonFromSides(
          shoulderVertices,
          points,
          area.roadRight,
          area.right,
          0.015,
        )
      }
      appendTaggedTurnArrows(turnArrowVertices, part, ROAD_MARKING_Y)
    }
  }

  let junctionCount = 0
  const junctionAreas = []
  for (const node of nodes.values()) {
    if (node.roads.size < 2) continue
    const arms = node.arms
    if (arms.length < 2) continue
    junctionCount += 1

    for (const arm of arms) {
      const normalX = -arm.directionZ
      const normalZ = arm.directionX
      const halfWidth = arm.road.pointWidths[arm.pointIndex] / 2
      node.boundaryPoints.push(
        {
          x: node.point.x + normalX * halfWidth,
          z: node.point.z + normalZ * halfWidth,
        },
        {
          x: node.point.x - normalX * halfWidth,
          z: node.point.z - normalZ * halfWidth,
        },
      )
    }

    const hull = createConvexHull(node.boundaryPoints)
    if (hull.length < 3) continue
    junctionAreas.push(hull)
    const center = node.point
    const dominantRoad = [...node.roads.values()].reduce((widest, current) => {
      const currentIndex = current.points.findIndex(
        (point) => getNodeKey(point) === getNodeKey(node.point),
      )
      const widestIndex = widest.points.findIndex(
        (point) => getNodeKey(point) === getNodeKey(node.point),
      )
      return current.pointWidths[currentIndex] > widest.pointWidths[widestIndex]
        ? current
        : widest
    })
    const junctionSurface = roadSurfaces[dominantRoad.surfaceType]
    for (let index = 0; index < hull.length; index += 1) {
      appendTriangle(
        junctionSurface.vertices,
        junctionSurface.colors,
        center,
        hull[index],
        hull[(index + 1) % hull.length],
        ROAD_SURFACE_Y,
        dominantRoad.color,
      )
    }

  }

  for (const crossing of crossings) {
    for (let stripe = 0; stripe < 6; stripe += 1) {
      const along =
        crossing.approach * (stripe - 2.5) * 0.43
      const center = {
        x: crossing.x + crossing.directionX * along,
        z: crossing.z + crossing.directionZ * along,
      }
      appendRibbon(
        whiteMarkingVertices,
        [
          {
            x: center.x - crossing.acrossX * (crossing.width / 2 - 0.18),
            z: center.z - crossing.acrossZ * (crossing.width / 2 - 0.18),
          },
          {
            x: center.x + crossing.acrossX * (crossing.width / 2 - 0.18),
            z: center.z + crossing.acrossZ * (crossing.width / 2 - 0.18),
          },
        ],
        0.13,
        ROAD_MARKING_Y,
      )
    }

    const stopCenter = {
      x: crossing.x - crossing.directionX * crossing.approach * 2.1,
      z: crossing.z - crossing.directionZ * crossing.approach * 2.1,
    }
    appendRibbon(
      stopLineVertices,
      [
        {
          x: stopCenter.x - crossing.acrossX * (crossing.width / 2 - 0.12),
          z: stopCenter.z - crossing.acrossZ * (crossing.width / 2 - 0.12),
        },
        {
          x: stopCenter.x + crossing.acrossX * (crossing.width / 2 - 0.12),
          z: stopCenter.z + crossing.acrossZ * (crossing.width / 2 - 0.12),
        },
      ],
      0.12,
      ROAD_MARKING_Y,
    )

    crossing.start = {
      x: crossing.x - crossing.acrossX * crossing.sidewalkOffset,
      z: crossing.z - crossing.acrossZ * crossing.sidewalkOffset,
    }
    crossing.end = {
      x: crossing.x + crossing.acrossX * crossing.sidewalkOffset,
      z: crossing.z + crossing.acrossZ * crossing.sidewalkOffset,
    }
  }

  const roadGeometries = Object.fromEntries(
    Object.entries(roadSurfaces).map(([surface, buffers]) => [
      surface,
      createPositionGeometry(buffers.vertices, 0.34, buffers.colors),
    ]),
  )
  const roadAreaIndex = createRoadAreaIndex(roads, junctionAreas)
  const remainingBuildingOverlaps = new Set()
  for (const ring of buildingRings) {
    if (roadAreaIndex.intersectsPolygon(ring)) {
      remainingBuildingOverlaps.add(ring)
    }
  }
  conflictReport.finalBuildingOverlaps = remainingBuildingOverlaps.size
  return {
    roadGeometry: roadGeometries.asphalt,
    roadGeometries,
    sidewalkGeometry: createPositionGeometry(sidewalkVertices),
    curbGeometry: createPositionGeometry(curbVertices),
    whiteMarkingGeometry: createPositionGeometry(whiteMarkingVertices),
    yellowMarkingGeometry: createPositionGeometry(yellowMarkingVertices),
    stopLineGeometry: createPositionGeometry(stopLineVertices),
    turnArrowGeometry: createPositionGeometry(turnArrowVertices),
    shoulderGeometry: createPositionGeometry(shoulderVertices),
    medianGeometry: createPositionGeometry(medianVertices),
    roads,
    crossings,
    walkwayPaths,
    junctionCount,
    junctionAreas,
    roadAreaIndex,
    overlappingBuildingRings: remainingBuildingOverlaps,
    conflictReport,
  }
}

function addRoadDebug(scene, roads, bounds) {
  const group = new THREE.Group()
  group.name = 'road-geometry-debug'

  const centerlinePositions = []
  const boundaryPositions = []
  for (const road of roads) {
    addLineSegments(centerlinePositions, road.points, ROAD_SURFACE_Y + 0.03)
    const { left, right } = getRibbonSides(
      road.points,
      road.pointWidths.map((width) => width / 2),
    )
    addLineSegments(boundaryPositions, left, ROAD_SURFACE_Y + 0.035)
    addLineSegments(boundaryPositions, right, ROAD_SURFACE_Y + 0.035)
  }

  const centerlines = new THREE.LineSegments(
    createPositionGeometry(centerlinePositions),
    new THREE.LineBasicMaterial({
      color: 0xffdf53,
      depthTest: true,
      depthWrite: false,
    }),
  )
  const boundaries = new THREE.LineSegments(
    createPositionGeometry(boundaryPositions),
    new THREE.LineBasicMaterial({
      color: 0x29e6d3,
      depthTest: true,
      depthWrite: false,
    }),
  )
  group.add(centerlines, boundaries)

  const groundOutline = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(bounds.minX, ROAD_SURFACE_Y + 0.04, bounds.minZ),
      new THREE.Vector3(bounds.maxX, ROAD_SURFACE_Y + 0.04, bounds.minZ),
      new THREE.Vector3(bounds.maxX, ROAD_SURFACE_Y + 0.04, bounds.maxZ),
      new THREE.Vector3(bounds.minX, ROAD_SURFACE_Y + 0.04, bounds.maxZ),
    ]),
    new THREE.LineBasicMaterial({
      color: 0xff4a4a,
      depthTest: true,
      depthWrite: false,
    }),
  )
  group.add(groundOutline)

  for (const road of roads) {
    const totalLength = road.points.slice(1).reduce((total, point, index) => {
      const previous = road.points[index]
      return total + Math.hypot(point.x - previous.x, point.z - previous.z)
    }, 0)
    const center = pointAtDistance(road.points, totalLength / 2)
    const normalX = -center.directionZ
    const normalZ = center.directionX
    const labelSide = Number(road.id) % 2 === 0 ? 1 : -1
    const labelOffset = labelSide * (road.width / 2 + 2.5)
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 64
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Unable to create road debug labels')
    context.fillStyle = 'rgba(20, 25, 27, 0.88)'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.fillStyle = '#ffffff'
    context.font = 'bold 20px sans-serif'
    context.textBaseline = 'middle'
    context.fillText(
      `way ${road.id} | ${road.minWidth.toFixed(1)}-${road.maxWidth.toFixed(1)} m | ${road.widthStatus}`,
      10,
      canvas.height / 2,
      canvas.width - 20,
    )
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    const label = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        depthTest: true,
        depthWrite: false,
      }),
    )
    label.position.set(
      center.x + normalX * labelOffset,
      ROAD_SURFACE_Y + 1.8,
      center.z + normalZ * labelOffset,
    )
    label.scale.set(2.4, 0.525, 1)
    group.add(label)
  }

  group.visible = false
  scene.add(group)
  return (visible) => {
    group.visible = visible
  }
}

export function addRoads(
  scene,
  roadData,
  textures,
  groundBounds,
) {
  const asphaltMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.asphaltColor,
    bumpMap: textures.asphaltBump,
    roughnessMap: textures.asphaltRoughness,
    bumpScale: 0.0015,
    roughness: 0.94,
    metalness: 0,
    vertexColors: true,
  })
  const roadMaterials = {
    asphalt: asphaltMaterial,
    concrete: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.concreteColor,
      bumpMap: textures.concreteBump,
      roughnessMap: textures.concreteRoughness,
      bumpScale: 0.0015,
      roughness: 0.91,
      metalness: 0,
      vertexColors: true,
    }),
    paving: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.concreteColor,
      bumpMap: textures.concreteBump,
      roughnessMap: textures.concreteRoughness,
      bumpScale: 0.0015,
      roughness: 0.9,
      metalness: 0,
      vertexColors: true,
    }),
    earth: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.earthColor,
      bumpMap: textures.earthBump,
      roughnessMap: textures.earthRoughness,
      bumpScale: 0.003,
      roughness: 1,
      metalness: 0,
      vertexColors: true,
    }),
  }
  const whiteMarkingMaterial = new THREE.MeshStandardMaterial({
    color: 0xe8e5dc,
    roughness: 0.82,
    side: THREE.DoubleSide,
  })
  const yellowMarkingMaterial = new THREE.MeshStandardMaterial({
    color: 0xd2aa4c,
    roughness: 0.84,
    side: THREE.DoubleSide,
  })
  for (const [surface, geometry] of Object.entries(roadData.roadGeometries)) {
    if (!geometry) continue
    const road = new THREE.Mesh(geometry, roadMaterials[surface])
    road.name = `osm-road-surface-${surface}`
    road.receiveShadow = true
    road.renderOrder = 1
    scene.add(road)
  }

  const addSurface = (geometry, name, material) => {
    if (!geometry) return
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.receiveShadow =
      name === 'road-sidewalks' ||
      name === 'road-curbs' ||
      name === 'road-medians' ||
      name === 'road-shoulders'
    scene.add(mesh)
  }
  addSurface(
    roadData.sidewalkGeometry,
    'road-sidewalks',
    new THREE.MeshStandardMaterial({
      color: 0xd0cec5,
      map: textures.concreteColor,
      bumpMap: textures.concreteBump,
      roughnessMap: textures.concreteRoughness,
      bumpScale: 0.0015,
      roughness: 0.93,
      metalness: 0,
      side: THREE.DoubleSide,
    }),
  )
  addSurface(
    roadData.curbGeometry,
    'road-curbs',
    new THREE.MeshStandardMaterial({
      color: 0xbdbbb1,
      map: textures.concreteColor,
      bumpMap: textures.concreteBump,
      roughnessMap: textures.concreteRoughness,
      bumpScale: 0.001,
      roughness: 0.94,
      metalness: 0,
      side: THREE.DoubleSide,
    }),
  )
  addSurface(
    roadData.whiteMarkingGeometry,
    'road-white-markings',
    whiteMarkingMaterial,
  )
  addSurface(
    roadData.yellowMarkingGeometry,
    'road-yellow-markings',
    yellowMarkingMaterial,
  )
  addSurface(
    roadData.stopLineGeometry,
    'road-stop-lines',
    whiteMarkingMaterial,
  )
  addSurface(
    roadData.turnArrowGeometry,
    'road-turn-arrows',
    whiteMarkingMaterial,
  )
  addSurface(
    roadData.shoulderGeometry,
    'road-shoulders',
    new THREE.MeshStandardMaterial({
      color: 0xaaa99f,
      map: textures.concreteColor,
      bumpMap: textures.concreteBump,
      roughnessMap: textures.concreteRoughness,
      bumpScale: 0.0015,
      roughness: 0.96,
      metalness: 0,
    }),
  )
  addSurface(
    roadData.medianGeometry,
    'road-medians',
    new THREE.MeshStandardMaterial({
      color: 0xb7b4a9,
      map: textures.concreteColor,
      bumpMap: textures.concreteBump,
      roughnessMap: textures.concreteRoughness,
      bumpScale: 0.001,
      roughness: 0.94,
      metalness: 0,
      side: THREE.DoubleSide,
    }),
  )

  let setDebugVisible
  return {
    setDebugVisible(visible) {
      if (!setDebugVisible && visible) {
        setDebugVisible = addRoadDebug(scene, roadData.roads, groundBounds)
      }
      if (setDebugVisible) setDebugVisible(visible)
    },
    junctionCount: roadData.junctionCount,
  }
}
