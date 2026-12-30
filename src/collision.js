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

function isPointInsideRectangle(point, center, cosine, sine) {
  const dx = point.x - center.x
  const dz = point.z - center.z
  const localX = cosine * dx - sine * dz
  const localZ = sine * dx + cosine * dz
  return (
    Math.abs(localX) < CAR_HALF_WIDTH - EPSILON &&
    Math.abs(localZ) < CAR_HALF_LENGTH - EPSILON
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

function rectangleCorners(center, cosine, sine) {
  return [
    [-CAR_HALF_WIDTH, -CAR_HALF_LENGTH],
    [CAR_HALF_WIDTH, -CAR_HALF_LENGTH],
    [CAR_HALF_WIDTH, CAR_HALF_LENGTH],
    [-CAR_HALF_WIDTH, CAR_HALF_LENGTH],
  ].map(([x, z]) => ({
    x: center.x + cosine * x + sine * z,
    z: center.z - sine * x + cosine * z,
  }))
}

function intersectsRectangle(ring, rectangle, center, cosine, sine) {
  if (rectangle.some((corner) => isPointInsidePolygon(corner, ring))) {
    return true
  }

  if (ring.some((point) => isPointInsideRectangle(point, center, cosine, sine))) {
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

export function createBuildingCollisionIndex(polygons) {
  const cells = new Map()
  const buildings = polygons
    .filter((ring) => ring.length >= 3)
    .map((ring) => ({ ring, bounds: getBounds(ring) }))

  for (const building of buildings) {
    const minCellX = Math.floor(building.bounds.minX / GRID_CELL_SIZE)
    const maxCellX = Math.floor(building.bounds.maxX / GRID_CELL_SIZE)
    const minCellZ = Math.floor(building.bounds.minZ / GRID_CELL_SIZE)
    const maxCellZ = Math.floor(building.bounds.maxZ / GRID_CELL_SIZE)

    for (let x = minCellX; x <= maxCellX; x += 1) {
      for (let z = minCellZ; z <= maxCellZ; z += 1) {
        const key = cellKey(x, z)
        const bucket = cells.get(key) ?? []
        bucket.push(building)
        cells.set(key, bucket)
      }
    }
  }

  function getNearby(bounds) {
    const candidates = new Set()
    const minCellX = Math.floor(bounds.minX / GRID_CELL_SIZE)
    const maxCellX = Math.floor(bounds.maxX / GRID_CELL_SIZE)
    const minCellZ = Math.floor(bounds.minZ / GRID_CELL_SIZE)
    const maxCellZ = Math.floor(bounds.maxZ / GRID_CELL_SIZE)

    for (let x = minCellX; x <= maxCellX; x += 1) {
      for (let z = minCellZ; z <= maxCellZ; z += 1) {
        for (const building of cells.get(cellKey(x, z)) ?? []) {
          candidates.add(building)
        }
      }
    }

    return candidates
  }

  function blocks(position, heading) {
    const cosine = Math.cos(heading)
    const sine = Math.sin(heading)
    const rectangle = rectangleCorners(position, cosine, sine)
    const bounds = getBounds(rectangle)

    for (const building of getNearby(bounds)) {
      if (
        building.bounds.maxX < bounds.minX ||
        building.bounds.minX > bounds.maxX ||
        building.bounds.maxZ < bounds.minZ ||
        building.bounds.minZ > bounds.maxZ
      ) {
        continue
      }

      if (intersectsRectangle(building.ring, rectangle, position, cosine, sine)) {
        return true
      }
    }

    return false
  }

  return { blocks }
}
