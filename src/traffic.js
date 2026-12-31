import * as THREE from 'three'
import * as RAPIER from '@dimforge/rapier3d-compat'

const TRAFFIC_LIMIT = 15
const SPAWN_MIN_DISTANCE = 42
const SPAWN_MAX_DISTANCE = 190
const DESPAWN_DISTANCE = 255
const SPAWN_DELAY = 1.5
const NON_DRIVABLE = new Set([
  'bridleway',
  'construction',
  'cycleway',
  'footway',
  'path',
  'pedestrian',
  'proposed',
  'steps',
])

const VEHICLE_TYPES = {
  autoRickshaw: {
    width: 1.45,
    length: 2.8,
    radius: 0.29,
    maxSpeed: 8.5,
    acceleration: 2.2,
    brake: 7,
    wheels: [
      [0, -0.88],
      [-0.55, 0.72],
      [0.55, 0.72],
    ],
  },
  rickshaw: {
    width: 1.25,
    length: 2.7,
    radius: 0.27,
    maxSpeed: 5.2,
    acceleration: 1.5,
    brake: 6,
    wheels: [
      [0, -1.02],
      [-0.5, 0.68],
      [0.5, 0.68],
    ],
  },
  motorcycle: {
    width: 0.78,
    length: 2.2,
    radius: 0.29,
    maxSpeed: 11,
    acceleration: 2.7,
    brake: 8,
    wheels: [
      [0, -0.72],
      [0, 0.72],
    ],
  },
  car: {
    width: 1.72,
    length: 4.05,
    radius: 0.32,
    maxSpeed: 13,
    acceleration: 2.8,
    brake: 8,
    wheels: [
      [-0.68, -1.25],
      [0.68, -1.25],
      [-0.68, 1.25],
      [0.68, 1.25],
    ],
  },
  bus: {
    width: 2.35,
    length: 7.1,
    radius: 0.4,
    maxSpeed: 8.8,
    acceleration: 1.7,
    brake: 6,
    wheels: [
      [-0.86, -2.45],
      [0.86, -2.45],
      [-0.86, 2.45],
      [0.86, 2.45],
    ],
  },
}

const TYPE_WEIGHTS = [
  ['autoRickshaw', 0.27],
  ['rickshaw', 0.2],
  ['motorcycle', 0.22],
  ['car', 0.25],
  ['bus', 0.06],
]

const BODY_COLORS = {
  autoRickshaw: [0xd1a62d, 0x2d8464, 0xc76837, 0xe7d2a7],
  rickshaw: [0x2c8a67, 0xd1b33c, 0x4c7480, 0xc8784c],
  motorcycle: [0x252b30, 0x355f68, 0x8c4a38, 0xc8b45b],
  car: [0x426b80, 0x9a4337, 0x8b8b83, 0x5d6e53],
  bus: [0x426f7d, 0xd4c59d, 0x6a795a],
}

function pointKey(point) {
  return `${Math.round(point.x * 100)},${Math.round(point.z * 100)}`
}

function isDrivable(road) {
  const tags = road.tags ?? {}
  return (
    !NON_DRIVABLE.has(road.type) &&
    tags.access !== 'no' &&
    tags.access !== 'private' &&
    tags.motor_vehicle !== 'no' &&
    tags.motor_vehicle !== 'private' &&
    road.points.length >= 2 &&
    road.width >= 2.6
  )
}

function getDirectedNetwork(roads) {
  const drivableRoads = roads.filter(isDrivable)
  const roadsAtPoint = new Map()

  for (const road of drivableRoads) {
    for (const point of road.points) {
      const key = pointKey(point)
      const uses = roadsAtPoint.get(key) ?? new Set()
      uses.add(road.id)
      roadsAtPoint.set(key, uses)
    }
  }

  const outgoing = new Map()
  const allEdges = []
  let nextId = 0

  function addEdge(road, points, segmentIndex, reverse = false) {
    const path = reverse ? [...points].reverse() : points
    const cumulative = [0]
    for (let index = 1; index < path.length; index += 1) {
      cumulative.push(
        cumulative[index - 1] +
          Math.hypot(
            path[index].x - path[index - 1].x,
            path[index].z - path[index - 1].z,
          ),
      )
    }
    const length = cumulative[cumulative.length - 1]
    if (length < 2) return null

    const edge = {
      id: nextId++,
      roadId: road.id,
      type: road.type,
      width: road.width,
      points: path,
      cumulative,
      length,
      from: pointKey(path[0]),
      to: pointKey(path[path.length - 1]),
      reverseId: null,
      segmentIndex,
    }
    const edges = outgoing.get(edge.from) ?? []
    edges.push(edge)
    outgoing.set(edge.from, edges)
    allEdges.push(edge)
    return edge
  }

  for (const road of drivableRoads) {
    const splitIndices = [0]
    for (let index = 1; index < road.points.length - 1; index += 1) {
      if ((roadsAtPoint.get(pointKey(road.points[index]))?.size ?? 0) > 1) {
        splitIndices.push(index)
      }
    }
    splitIndices.push(road.points.length - 1)

    const oneWay = road.tags.oneway
    const forwardOnly =
      oneWay === 'yes' ||
      oneWay === '1' ||
      oneWay === 'true' ||
      road.tags.junction === 'roundabout'
    const reverseOnly = oneWay === '-1'

    for (let index = 1; index < splitIndices.length; index += 1) {
      const start = splitIndices[index - 1]
      const end = splitIndices[index]
      const points = road.points.slice(start, end + 1)
      let forward = null
      let reverse = null
      if (!reverseOnly) forward = addEdge(road, points, start)
      if (!forwardOnly) reverse = addEdge(road, points, start, true)
      if (forward && reverse) {
        forward.reverseId = reverse.id
        reverse.reverseId = forward.id
      }
    }
  }

  return { outgoing, edges: allEdges }
}

function sampleEdge(edge, distance, vehicleWidth) {
  const clampedDistance = THREE.MathUtils.clamp(distance, 0, edge.length)
  let segment = 0
  while (
    segment < edge.cumulative.length - 2 &&
    edge.cumulative[segment + 1] < clampedDistance
  ) {
    segment += 1
  }

  const start = edge.points[segment]
  const end = edge.points[segment + 1]
  const segmentLength = edge.cumulative[segment + 1] - edge.cumulative[segment]
  const ratio =
    segmentLength > 0
      ? (clampedDistance - edge.cumulative[segment]) / segmentLength
      : 0
  const x = start.x + (end.x - start.x) * ratio
  const z = start.z + (end.z - start.z) * ratio
  const directionX = (end.x - start.x) / Math.max(segmentLength, 0.001)
  const directionZ = (end.z - start.z) / Math.max(segmentLength, 0.001)
  const heading = Math.atan2(-directionX, -directionZ)
  const rightX = Math.cos(heading)
  const rightZ = -Math.sin(heading)
  const nodeFade = THREE.MathUtils.clamp(
    Math.min(clampedDistance, edge.length - clampedDistance) / 4,
    0,
    1,
  )
  const availableOffset = Math.max(0, (edge.width - vehicleWidth) / 2 - 0.12)
  const laneOffset = Math.min(1.3, edge.width * 0.18, availableOffset)

  return {
    x: x - rightX * laneOffset * nodeFade,
    z: z - rightZ * laneOffset * nodeFade,
    heading,
  }
}

function getVehicleType() {
  let choice = Math.random()
  for (const [type, weight] of TYPE_WEIGHTS) {
    choice -= weight
    if (choice <= 0) return type
  }
  return 'car'
}

function getAheadDistance(origin, heading, target) {
  const dx = target.x - origin.x
  const dz = target.z - origin.z
  const forwardX = -Math.sin(heading)
  const forwardZ = -Math.cos(heading)
  const rightX = Math.cos(heading)
  const rightZ = -Math.sin(heading)
  const forward = dx * forwardX + dz * forwardZ
  const lateral = Math.abs(dx * rightX + dz * rightZ)
  return { forward, lateral }
}

function createModels() {
  const geometryCache = new Map()
  const tireMaterial = new THREE.MeshStandardMaterial({
    color: 0x1e2222,
    roughness: 0.95,
  })
  const glassMaterial = new THREE.MeshStandardMaterial({
    color: 0x263f49,
    metalness: 0.1,
    roughness: 0.3,
  })
  const trimMaterial = new THREE.MeshStandardMaterial({
    color: 0x303433,
    roughness: 0.78,
  })
  const lightMaterial = new THREE.MeshBasicMaterial({ color: 0xe6d6a5 })

  function geometryFor(key, create) {
    if (!geometryCache.has(key)) geometryCache.set(key, create())
    return geometryCache.get(key)
  }

  function addBox(group, size, position, material) {
    const key = `box:${size.join(',')}`
    const mesh = new THREE.Mesh(
      geometryFor(key, () => new THREE.BoxGeometry(...size)),
      material,
    )
    mesh.position.set(...position)
    mesh.castShadow = false
    group.add(mesh)
    return mesh
  }

  function addWheel(group, x, z, radius, wheels) {
    const width = 0.16
    const key = `wheel:${radius}:${width}`
    const wheel = new THREE.Mesh(
      geometryFor(
        key,
        () => new THREE.CylinderGeometry(radius, radius, width, 10),
      ),
      tireMaterial,
    )
    wheel.rotation.z = Math.PI / 2
    wheel.position.set(x, radius, z)
    wheel.castShadow = false
    group.add(wheel)
    wheels.push(wheel)
  }

  function create(type) {
    const spec = VEHICLE_TYPES[type]
    const group = new THREE.Group()
    const wheels = []
    const bodyMaterial = new THREE.MeshStandardMaterial({
      color: BODY_COLORS[type][Math.floor(Math.random() * BODY_COLORS[type].length)],
      roughness: 0.48,
      metalness: 0.12,
    })

    if (type === 'motorcycle') {
      for (const [x, z] of spec.wheels) addWheel(group, x, z, spec.radius, wheels)
      addBox(group, [0.42, 0.34, 0.92], [0, 0.72, 0], bodyMaterial)
      addBox(group, [0.36, 0.42, 0.34], [0, 1.12, -0.03], trimMaterial)
      addBox(group, [0.26, 0.26, 0.26], [0, 1.46, -0.03], bodyMaterial)
    } else if (type === 'bus') {
      addBox(group, [spec.width, 2.2, spec.length], [0, 1.5, 0], bodyMaterial)
      addBox(group, [spec.width - 0.14, 0.78, spec.length - 0.8], [0, 1.83, -0.05], glassMaterial)
      for (const [x, z] of spec.wheels) addWheel(group, x, z, spec.radius, wheels)
      addBox(group, [spec.width - 0.2, 0.22, 0.2], [0, 0.52, -spec.length / 2], lightMaterial)
    } else if (type === 'car') {
      addBox(group, [spec.width, 0.52, spec.length * 0.88], [0, 0.63, 0], bodyMaterial)
      addBox(group, [spec.width * 0.78, 0.5, 1.8], [0, 1.12, -0.08], bodyMaterial)
      addBox(group, [spec.width * 0.74, 0.34, 1.55], [0, 1.12, -0.05], glassMaterial)
      for (const [x, z] of spec.wheels) addWheel(group, x, z, spec.radius, wheels)
      addBox(group, [spec.width * 0.72, 0.12, 0.08], [0, 0.7, -spec.length * 0.43], lightMaterial)
    } else {
      const isAutoRickshaw = type === 'autoRickshaw'
      const bodyLength = isAutoRickshaw ? 2.35 : 1.95
      addBox(
        group,
        [spec.width, isAutoRickshaw ? 0.7 : 0.48, bodyLength],
        [0, isAutoRickshaw ? 0.76 : 0.62, 0.08],
        bodyMaterial,
      )
      addBox(
        group,
        [spec.width * 0.9, 0.12, isAutoRickshaw ? 1.58 : 1.12],
        [0, isAutoRickshaw ? 1.55 : 1.57, 0.16],
        bodyMaterial,
      )
      if (isAutoRickshaw) {
        addBox(group, [spec.width * 0.82, 0.48, 0.06], [0, 1.19, -0.76], glassMaterial)
      } else {
        addBox(group, [0.12, 0.83, 0.12], [-0.52, 1.16, -0.1], trimMaterial)
        addBox(group, [0.12, 0.83, 0.12], [0.52, 1.16, -0.1], trimMaterial)
      }
      for (const [x, z] of spec.wheels) addWheel(group, x, z, spec.radius, wheels)
    }

    return { group, wheels, bodyMaterial }
  }

  return { create }
}

export function createTraffic(scene, roads, world) {
  const network = getDirectedNetwork(roads)
  if (network.outgoing.size === 0) {
    throw new Error('No drivable OSM roads are available for traffic')
  }

  const models = createModels()
  const agents = []
  const edges = network.edges.filter((edge) => edge.length >= 18)
  if (edges.length === 0) {
    throw new Error('No drivable OSM road segments are long enough for traffic')
  }
  let spawnDelay = SPAWN_DELAY

  function chooseNextEdge(edge) {
    const choices = network.outgoing.get(edge.to) ?? []
    const withoutReverse = choices.filter(
      (candidate) => candidate.id !== edge.reverseId,
    )
    const available = withoutReverse.length > 0 ? withoutReverse : choices
    return available.length > 0
      ? available[Math.floor(Math.random() * available.length)]
      : null
  }

  function spawnAgent(playerPosition, camera) {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const edge = edges[Math.floor(Math.random() * edges.length)]

      const type = getVehicleType()
      const spec = VEHICLE_TYPES[type]
      const progress = 7 + Math.random() * (edge.length - 14)
      const position = sampleEdge(edge, progress, spec.width)
      const distance = Math.hypot(
        position.x - playerPosition.x,
        position.z - playerPosition.z,
      )
      if (distance < SPAWN_MIN_DISTANCE || distance > SPAWN_MAX_DISTANCE) continue

      const projected = new THREE.Vector3(position.x, 1.2, position.z).project(camera)
      if (
        projected.z >= -1 &&
        projected.z <= 1 &&
        Math.abs(projected.x) < 1.08 &&
        Math.abs(projected.y) < 1.08
      ) {
        continue
      }
      if (
        agents.some(
          (agent) =>
            Math.hypot(
              position.x - agent.position.x,
              position.z - agent.position.z,
            ) < 18,
        )
      ) {
        continue
      }

      const model = models.create(type)
      model.group.name = `traffic-${type}`
      scene.add(model.group)
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased()
          .setTranslation(position.x, 0.025, position.z)
          .setRotation({
            x: 0,
            y: Math.sin(position.heading / 2),
            z: 0,
            w: Math.cos(position.heading / 2),
          }),
      )
      body.userData = { kind: 'traffic', type }
      const collider = world.createCollider(
        RAPIER.ColliderDesc.cuboid(
          spec.width / 2,
          type === 'bus' ? 1.15 : 0.75,
          spec.length / 2,
        )
          .setTranslation(0, type === 'bus' ? 1.4 : 0.9, 0)
          .setFriction(0.65)
          .setRestitution(0.18)
          .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
        body,
      )
      collider.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS)
      const agent = {
        type,
        spec,
        edge,
        progress,
        speed: spec.maxSpeed * (0.25 + Math.random() * 0.2),
        position,
        group: model.group,
        wheels: model.wheels,
        bodyMaterial: model.bodyMaterial,
        body,
      }
      model.group.position.set(position.x, 0.025, position.z)
      model.group.rotation.y = position.heading
      agents.push(agent)
      return true
    }
    return false
  }

  function getSafeSpeed(agent, playerPosition, playerDimensions, pedestrians) {
    let targetSpeed = agent.spec.maxSpeed
    const playerAhead = getAheadDistance(
      agent.position,
      agent.position.heading,
      playerPosition,
    )
    if (
      playerAhead.forward > 0 &&
      playerAhead.lateral < (agent.spec.width + playerDimensions.width) / 2 + 1
    ) {
      const gap =
        playerAhead.forward -
        (agent.spec.length + playerDimensions.length) / 2 -
        3
      targetSpeed = Math.min(
        targetSpeed,
        Math.sqrt(Math.max(0, 2 * agent.spec.brake * gap)),
      )
    }

    for (const other of agents) {
      if (other === agent) continue
      const ahead = getAheadDistance(
        agent.position,
        agent.position.heading,
        other.position,
      )
      if (
        ahead.forward <= 0 ||
        ahead.lateral >= (agent.spec.width + other.spec.width) / 2 + 0.8
      ) {
        continue
      }
      const gap = ahead.forward - (agent.spec.length + other.spec.length) / 2 - 2
      targetSpeed = Math.min(
        targetSpeed,
        Math.sqrt(Math.max(0, 2 * agent.spec.brake * gap)),
      )
    }

    if (pedestrians.isPedestrianAhead(agent.position, agent.position.heading, 18)) {
      targetSpeed = 0
    }
    return targetSpeed
  }

  function advanceAgent(agent, distance) {
    let remaining = distance
    let transitions = 0
    while (remaining > 0 && transitions < 32) {
      const available = agent.edge.length - agent.progress
      if (remaining < available) {
        agent.progress += remaining
        remaining = 0
      } else {
        remaining -= available
        const nextEdge = chooseNextEdge(agent.edge)
        if (!nextEdge) return false
        agent.edge = nextEdge
        agent.progress = 0
        transitions += 1
      }
    }

    agent.position = sampleEdge(agent.edge, agent.progress, agent.spec.width)
    agent.group.position.set(agent.position.x, 0.025, agent.position.z)
    agent.group.rotation.y = agent.position.heading
    agent.body.setNextKinematicTranslation({
      x: agent.position.x,
      y: 0.025,
      z: agent.position.z,
    })
    agent.body.setNextKinematicRotation({
      x: 0,
      y: Math.sin(agent.position.heading / 2),
      z: 0,
      w: Math.cos(agent.position.heading / 2),
    })
    for (const wheel of agent.wheels) {
      wheel.rotation.x += distance / agent.spec.radius
    }
    return true
  }

  function update(delta, player, pedestrians, camera) {
    const playerPosition = player.model.position
    const removeAgent = (index) => {
      const [agent] = agents.splice(index, 1)
      scene.remove(agent.group)
      world.removeRigidBody(agent.body)
      agent.bodyMaterial.dispose()
    }

    for (let index = agents.length - 1; index >= 0; index -= 1) {
      const agent = agents[index]
      if (
        Math.hypot(
          agent.position.x - playerPosition.x,
          agent.position.z - playerPosition.z,
        ) > DESPAWN_DISTANCE
      ) {
        removeAgent(index)
      }
    }

    const speeds = agents.map((agent) => {
      const target = getSafeSpeed(
        agent,
        playerPosition,
        player.dimensions,
        pedestrians,
      )
      const change = THREE.MathUtils.clamp(
        target - agent.speed,
        -agent.spec.brake * delta,
        agent.spec.acceleration * delta,
      )
      return agent.speed + change
    })

    for (let index = 0; index < agents.length; index += 1) {
      const agent = agents[index]
      agent.speed = speeds[index]
      if (!advanceAgent(agent, agent.speed * delta)) {
        removeAgent(index)
        speeds.splice(index, 1)
        index -= 1
      }
    }

    spawnDelay = Math.max(0, spawnDelay - delta)
    if (spawnDelay === 0) {
      let attempts = 0
      while (agents.length < TRAFFIC_LIMIT && attempts < TRAFFIC_LIMIT * 8) {
        attempts += 1
        if (!spawnAgent(playerPosition, camera)) break
      }
    }
  }

  return {
    update,
    get count() {
      return agents.length
    },
    get markers() {
      return agents.map((agent) => ({
        x: agent.position.x,
        z: agent.position.z,
        type: agent.type,
      }))
    },
  }
}
