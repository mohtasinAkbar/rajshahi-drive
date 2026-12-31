import * as THREE from 'three'

export const GARAGES = [
  { id: 'padma', name: 'Padma Pit Stop', lat: 24.3653, lon: 88.5981 },
  { id: 'station', name: 'Station Road Works', lat: 24.3735, lon: 88.6077 },
  { id: 'clocktower', name: 'Clocktower Motor Shed', lat: 24.3613, lon: 88.5908 },
  { id: 'northgate', name: 'Northgate Auto Yard', lat: 24.3709, lon: 88.5997 },
  { id: 'garden', name: 'Green Garden Garage', lat: 24.3575, lon: 88.6118 },
]

const NON_DRIVABLE_TYPES = new Set([
  'cycleway',
  'footway',
  'path',
  'pedestrian',
  'steps',
])

const SPAWN_HALF_WIDTH = 0.96
const SPAWN_HALF_LENGTH = 2.15
const SPAWN_CLEARANCE_DISTANCE = 160
const SPAWN_REVERSE_CLEARANCE_DISTANCE = 30
const SPAWN_CLEARANCE_STEP = 0.25

const roadDistances = new WeakMap()

function getRoadDistances(road) {
  if (!roadDistances.has(road)) {
    const distances = [0]
    for (let index = 1; index < road.points.length; index += 1) {
      const previous = road.points[index - 1]
      const current = road.points[index]
      distances.push(
        distances[index - 1] +
          Math.hypot(current.x - previous.x, current.z - previous.z),
      )
    }
    roadDistances.set(road, distances)
  }
  return roadDistances.get(road)
}

function sampleRoad(road, distances, distance) {
  if (distance < 0 || distance > distances[distances.length - 1]) return null
  let low = 0
  let high = distances.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (distances[middle] < distance) low = middle + 1
    else high = middle
  }
  const index = Math.max(0, low - 1)
  const segmentLength = distances[index + 1] - distances[index]
  const ratio =
    segmentLength > 0 ? (distance - distances[index]) / segmentLength : 0
  const start = road.points[index]
  const end = road.points[index + 1]
  return {
    x: start.x + (end.x - start.x) * ratio,
    z: start.z + (end.z - start.z) * ratio,
    width:
      road.pointWidths[index] +
      (road.pointWidths[index + 1] - road.pointWidths[index]) * ratio,
  }
}

function nearestRoadPoint(target, roads, footprintFits) {
  const candidates = []

  for (const road of roads) {
    if (NON_DRIVABLE_TYPES.has(road.type)) continue
    const distances = getRoadDistances(road)
    for (let index = 1; index < road.points.length; index += 1) {
      const start = road.points[index - 1]
      const end = road.points[index]
      const dx = end.x - start.x
      const dz = end.z - start.z
      const lengthSquared = dx * dx + dz * dz
      if (lengthSquared < 0.01) continue
      const ratio = THREE.MathUtils.clamp(
        ((target.x - start.x) * dx + (target.z - start.z) * dz) /
          lengthSquared,
        0,
        1,
      )
      const x = start.x + dx * ratio
      const z = start.z + dz * ratio
      const length = Math.sqrt(lengthSquared)
      const heading = Math.atan2(-dx / length, -dz / length)
      candidates.push({
        road,
        x,
        z,
        heading,
        roadDistance: distances[index - 1] + Math.sqrt(lengthSquared) * ratio,
        distance: Math.hypot(target.x - x, target.z - z),
        normal: { x: -dz / length, z: dx / length },
      })
    }
  }

  candidates.sort((first, second) => first.distance - second.distance)
  for (const candidate of candidates) {
    for (const direction of [1, -1]) {
      const heading =
        direction === 1 ? candidate.heading : candidate.heading + Math.PI
      const position = {
        x: candidate.x,
        z: candidate.z,
      }
      const distances = getRoadDistances(candidate.road)
      let clearAhead = true
      for (
        let distance = 0;
        distance <= SPAWN_CLEARANCE_DISTANCE;
        distance += SPAWN_CLEARANCE_STEP
      ) {
        const forward = {
          x: position.x - Math.sin(heading) * distance,
          z: position.z - Math.cos(heading) * distance,
        }
        const roadPoint = sampleRoad(
          candidate.road,
          distances,
          candidate.roadDistance + direction * distance,
        )
        const availableHalfWidth = roadPoint
          ? roadPoint.width / 2 - SPAWN_HALF_WIDTH - 0.15
          : -1
        if (
          !roadPoint ||
          Math.hypot(forward.x - roadPoint.x, forward.z - roadPoint.z) >
            availableHalfWidth ||
          !footprintFits(forward, heading)
        ) {
          clearAhead = false
          break
        }
      }
      if (clearAhead) {
        for (
          let distance = SPAWN_CLEARANCE_STEP;
          distance <= SPAWN_REVERSE_CLEARANCE_DISTANCE;
          distance += SPAWN_CLEARANCE_STEP
        ) {
          const reverse = {
            x: position.x + Math.sin(heading) * distance,
            z: position.z + Math.cos(heading) * distance,
          }
          if (!footprintFits(reverse, heading)) {
            clearAhead = false
            break
          }
        }
      }
      if (!clearAhead) continue
      return { ...candidate, ...position, heading }
    }
  }

  throw new Error('No clear road spawn point was found for a garage')
}

function addGarageModel(scene, garage, position, normal, heading) {
  const group = new THREE.Group()
  group.position.set(
    position.x + normal.x * 8,
    0,
    position.z + normal.z * 8,
  )
  group.rotation.y = heading

  const wallMaterial = new THREE.MeshStandardMaterial({
    color: 0x9b8064,
    roughness: 0.88,
  })
  const roofMaterial = new THREE.MeshStandardMaterial({
    color: 0x384849,
    metalness: 0.42,
    roughness: 0.55,
  })
  const doorMaterial = new THREE.MeshStandardMaterial({
    color: 0x273b3b,
    roughness: 0.72,
  })
  const walls = new THREE.Mesh(
    new THREE.BoxGeometry(6.5, 3.2, 7.5),
    wallMaterial,
  )
  walls.position.y = 1.6
  walls.castShadow = true
  walls.receiveShadow = true
  group.add(walls)

  const door = new THREE.Mesh(
    new THREE.BoxGeometry(3.2, 2.45, 0.12),
    doorMaterial,
  )
  door.position.set(0, 1.25, -3.81)
  group.add(door)

  const roof = new THREE.Mesh(
    new THREE.BoxGeometry(7.1, 0.28, 8.1),
    roofMaterial,
  )
  roof.position.y = 3.32
  roof.castShadow = true
  group.add(roof)

  const signCanvas = document.createElement('canvas')
  signCanvas.width = 512
  signCanvas.height = 96
  const context = signCanvas.getContext('2d')
  if (!context) throw new Error('Unable to create garage sign')
  context.fillStyle = '#263436'
  context.fillRect(0, 0, signCanvas.width, signCanvas.height)
  context.fillStyle = '#f1dfaa'
  context.font = 'bold 34px system-ui, sans-serif'
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText(garage.name, signCanvas.width / 2, signCanvas.height / 2)
  const signTexture = new THREE.CanvasTexture(signCanvas)
  signTexture.colorSpace = THREE.SRGBColorSpace
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(5.4, 1),
    new THREE.MeshBasicMaterial({ map: signTexture }),
  )
  sign.position.set(0, 2.85, -3.89)
  group.add(sign)
  group.name = `garage-${garage.id}`
  scene.add(group)
}

export function createGarages(
  scene,
  roads,
  toWorldPosition,
  roadSurfaceIndex,
  buildingCollisionIndex,
) {
  const garages = GARAGES.map((garage) => {
    const target = toWorldPosition({ lat: garage.lat, lon: garage.lon })
    const spawn = nearestRoadPoint(target, roads, (position, heading) => {
      return (
        roadSurfaceIndex.containsVehicleFootprint(
          position,
          heading,
          SPAWN_HALF_WIDTH,
          SPAWN_HALF_LENGTH,
        ) &&
        !buildingCollisionIndex.blocks(
          position,
          heading,
          SPAWN_HALF_WIDTH,
          SPAWN_HALF_LENGTH,
        )
      )
    })
    addGarageModel(scene, garage, spawn, spawn.normal, spawn.heading)
    return {
      ...garage,
      spawn: { x: spawn.x, z: spawn.z, heading: spawn.heading },
    }
  })

  return garages
}
