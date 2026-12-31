const CAR_HALF_WIDTH = 1.02
const CAR_HALF_LENGTH = 2.12
const GRID_CELL_SIZE = 32
const EPSILON = 1e-7

function getBounds(ring) {
  const bounds = {
    minX: Infinity,
    maxX: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
  }
  for (const point of ring) {
    bounds.minX = Math.min(bounds.minX, point.x)
    bounds.maxX = Math.max(bounds.maxX, point.x)
    bounds.minZ = Math.min(bounds.minZ, point.z)
    bounds.maxZ = Math.max(bounds.maxZ, point.z)
  }
  return bounds
}

function cellKey(x, z) {
  return `${x},${z}`
}

function isPointOnSegment(point, start, end) {
  const cross =
    (point.x - start.x) * (end.z - start.z) -
    (point.z - start.z) * (end.x - start.x)
  if (Math.abs(cross) > EPSILON) return false

  return (
    point.x >= Math.min(start.x, end.x) - EPSILON &&
    point.x <= Math.max(start.x, end.x) + EPSILON &&
    point.z >= Math.min(start.z, end.z) - EPSILON &&
    point.z <= Math.max(start.z, end.z) + EPSILON
  )
}

function isPointInsidePolygon(point, ring) {
  let inside = false

  for (
    let index = 0, previous = ring.length - 1;
    index < ring.length;
    previous = index, index += 1
  ) {
    const start = ring[previous]
    const end = ring[index]
    if (isPointOnSegment(point, start, end)) return false

    if (
      (end.z > point.z) !== (start.z > point.z) &&
      point.x <
        ((start.x - end.x) * (point.z - end.z)) / (start.z - end.z) +
          end.x
    ) {
      inside = !inside
    }
  }

  return inside
}

function isPointInsideRectangle(
  point,
  center,
  cosine,
  sine,
  halfWidth,
  halfLength,
) {
  const dx = point.x - center.x
  const dz = point.z - center.z
  const localX = cosine * dx - sine * dz
  const localZ = sine * dx + cosine * dz
  return (
    Math.abs(localX) < halfWidth - EPSILON &&
    Math.abs(localZ) < halfLength - EPSILON
  )
}

function cross(start, end, point) {
  return (
    (end.x - start.x) * (point.z - start.z) -
    (end.z - start.z) * (point.x - start.x)
  )
}

function segmentsProperlyIntersect(a, b, c, d) {
  const abC = cross(a, b, c)
  const abD = cross(a, b, d)
  const cdA = cross(c, d, a)
  const cdB = cross(c, d, b)

  return (
    ((abC > EPSILON && abD < -EPSILON) ||
      (abC < -EPSILON && abD > EPSILON)) &&
    ((cdA > EPSILON && cdB < -EPSILON) ||
      (cdA < -EPSILON && cdB > EPSILON))
  )
}

function segmentsIntersect(a, b, c, d) {
  return (
    segmentsProperlyIntersect(a, b, c, d) ||
    isPointOnSegment(a, c, d) ||
    isPointOnSegment(b, c, d) ||
    isPointOnSegment(c, a, b) ||
    isPointOnSegment(d, a, b)
  )
}

function pointInPolygonOrOnBoundary(point, ring) {
  return (
    ring.some((end, index) =>
      isPointOnSegment(point, ring[(index + ring.length - 1) % ring.length], end),
    ) || isPointInsidePolygon(point, ring)
  )
}

export function polygonsIntersect(first, second) {
  if (first.length < 3 || second.length < 3) return false
  if (
    first.some((point) => pointInPolygonOrOnBoundary(point, second)) ||
    second.some((point) => pointInPolygonOrOnBoundary(point, first))
  ) {
    return true
  }

  for (let firstIndex = 0; firstIndex < first.length; firstIndex += 1) {
    const firstStart = first[firstIndex]
    const firstEnd = first[(firstIndex + 1) % first.length]
    for (let secondIndex = 0; secondIndex < second.length; secondIndex += 1) {
      if (
        segmentsIntersect(
          firstStart,
          firstEnd,
          second[secondIndex],
          second[(secondIndex + 1) % second.length],
        )
      ) {
        return true
      }
    }
  }
  return false
}

function distancePointToSegment(point, start, end) {
  const dx = end.x - start.x
  const dz = end.z - start.z
  const lengthSquared = dx * dx + dz * dz
  if (lengthSquared <= EPSILON) {
    return Math.hypot(point.x - start.x, point.z - start.z)
  }
  const ratio = Math.max(
    0,
    Math.min(
      1,
      ((point.x - start.x) * dx + (point.z - start.z) * dz) /
        lengthSquared,
    ),
  )
  return Math.hypot(
    point.x - (start.x + dx * ratio),
    point.z - (start.z + dz * ratio),
  )
}

export function distanceSegmentToPolygon(start, end, ring) {
  if (
    pointInPolygonOrOnBoundary(start, ring) ||
    pointInPolygonOrOnBoundary(end, ring)
  ) {
    return 0
  }
  let minimum = Infinity
  for (let index = 0; index < ring.length; index += 1) {
    const edgeStart = ring[index]
    const edgeEnd = ring[(index + 1) % ring.length]
    if (segmentsIntersect(start, end, edgeStart, edgeEnd)) return 0
    minimum = Math.min(
      minimum,
      distancePointToSegment(start, edgeStart, edgeEnd),
      distancePointToSegment(end, edgeStart, edgeEnd),
      distancePointToSegment(edgeStart, start, end),
      distancePointToSegment(edgeEnd, start, end),
    )
  }
  return minimum
}

function rectangleCorners(
  center,
  cosine,
  sine,
  halfWidth = CAR_HALF_WIDTH,
  halfLength = CAR_HALF_LENGTH,
) {
  return [
    [-halfWidth, -halfLength],
    [halfWidth, -halfLength],
    [halfWidth, halfLength],
    [-halfWidth, halfLength],
  ].map(([x, z]) => ({
    x: center.x + cosine * x + sine * z,
    z: center.z - sine * x + cosine * z,
  }))
}

function intersectsRectangle(
  ring,
  rectangle,
  center,
  cosine,
  sine,
  halfWidth,
  halfLength,
) {
  if (rectangle.some((corner) => isPointInsidePolygon(corner, ring))) {
    return true
  }

  if (
    ring.some((point) =>
      isPointInsideRectangle(
        point,
        center,
        cosine,
        sine,
        halfWidth,
        halfLength,
      ),
    )
  ) {
    return true
  }

  for (let rectangleIndex = 0; rectangleIndex < rectangle.length; rectangleIndex += 1) {
    const rectangleStart = rectangle[rectangleIndex]
    const rectangleEnd = rectangle[(rectangleIndex + 1) % rectangle.length]

    for (let ringIndex = 0; ringIndex < ring.length; ringIndex += 1) {
      const ringStart = ring[ringIndex]
      const ringEnd = ring[(ringIndex + 1) % ring.length]
      if (segmentsProperlyIntersect(rectangleStart, rectangleEnd, ringStart, ringEnd)) {
        return true
      }
    }
  }

  return false
}

export function createPolygonSpatialIndex(polygons, cellSize = GRID_CELL_SIZE) {
  const cells = new Map()
  const buildings = polygons
    .filter((ring) => ring.length >= 3)
    .map((ring) => ({ ring, bounds: getBounds(ring) }))

  for (const building of buildings) {
    const minCellX = Math.floor(building.bounds.minX / cellSize)
    const maxCellX = Math.floor(building.bounds.maxX / cellSize)
    const minCellZ = Math.floor(building.bounds.minZ / cellSize)
    const maxCellZ = Math.floor(building.bounds.maxZ / cellSize)

    for (let x = minCellX; x <= maxCellX; x += 1) {
      for (let z = minCellZ; z <= maxCellZ; z += 1) {
        const key = cellKey(x, z)
        const bucket = cells.get(key) ?? []
        bucket.push(building)
        cells.set(key, bucket)
      }
    }
  }

  function queryBounds(bounds) {
    const candidates = new Set()
    const minCellX = Math.floor(bounds.minX / cellSize)
    const maxCellX = Math.floor(bounds.maxX / cellSize)
    const minCellZ = Math.floor(bounds.minZ / cellSize)
    const maxCellZ = Math.floor(bounds.maxZ / cellSize)

    for (let x = minCellX; x <= maxCellX; x += 1) {
      for (let z = minCellZ; z <= maxCellZ; z += 1) {
        for (const building of cells.get(cellKey(x, z)) ?? []) {
          candidates.add(building)
        }
      }
    }

    return [...candidates].filter(
      (candidate) =>
        candidate.bounds.maxX >= bounds.minX &&
        candidate.bounds.minX <= bounds.maxX &&
        candidate.bounds.maxZ >= bounds.minZ &&
        candidate.bounds.minZ <= bounds.maxZ,
    )
  }

  function intersectingPolygons(ring) {
    const bounds = getBounds(ring)
    return queryBounds(bounds).filter((candidate) =>
      polygonsIntersect(candidate.ring, ring),
    )
  }

  function intersectsPolygon(ring) {
    return intersectingPolygons(ring).length > 0
  }

  function containsPoint(point) {
    const bounds = {
      minX: point.x - EPSILON,
      maxX: point.x + EPSILON,
      minZ: point.z - EPSILON,
      maxZ: point.z + EPSILON,
    }
    return queryBounds(bounds).some((candidate) =>
      pointInPolygonOrOnBoundary(point, candidate.ring),
    )
  }

  return {
    buildings,
    queryBounds,
    intersectingPolygons,
    intersectsPolygon,
    containsPoint,
  }
}

export function createBuildingCollisionIndex(polygons) {
  const index = createPolygonSpatialIndex(polygons)

  function blocks(
    position,
    heading,
    halfWidth = CAR_HALF_WIDTH,
    halfLength = CAR_HALF_LENGTH,
  ) {
    const cosine = Math.cos(heading)
    const sine = Math.sin(heading)
    const rectangle = rectangleCorners(
      position,
      cosine,
      sine,
      halfWidth,
      halfLength,
    )
    const bounds = getBounds(rectangle)

    for (const building of index.queryBounds(bounds)) {
      if (
        intersectsRectangle(
          building.ring,
          rectangle,
          position,
          cosine,
          sine,
          halfWidth,
          halfLength,
        )
      ) {
        return true
      }
    }

    return false
  }

  function blocksSegment(start, end, clearance = 0.4) {
    const bounds = {
      minX: Math.min(start.x, end.x) - clearance,
      maxX: Math.max(start.x, end.x) + clearance,
      minZ: Math.min(start.z, end.z) - clearance,
      maxZ: Math.max(start.z, end.z) + clearance,
    }

    return index.queryBounds(bounds).some(
      (building) =>
        distanceSegmentToPolygon(start, end, building.ring) <= clearance,
    )
  }

  return {
    blocks,
    blocksSegment,
    intersectsPolygon: index.intersectsPolygon,
  }
}
