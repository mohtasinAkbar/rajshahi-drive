import * as THREE from 'three'

const PEDESTRIAN_LIMIT = 40
const VISIBLE_RADIUS = 190
const WALK_SPEED = 0.72
const CROSSING_SPEED = 1.05

const CLOTHING = [
  { upper: 0x4d8177, lower: 0x49555d, upperStyle: 'shirt', lowerStyle: 'lungi' },
  { upper: 0xd7c5a1, lower: 0x494e4a, upperStyle: 'panjabi', lowerStyle: 'trousers' },
  { upper: 0x9b514d, lower: 0xa26472, upperStyle: 'saree', lowerStyle: 'saree' },
  { upper: 0x627c99, lower: 0x4f5659, upperStyle: 'shirt', lowerStyle: 'trousers' },
]

function getLength(points) {
  let length = 0
  for (let index = 1; index < points.length; index += 1) {
    length += Math.hypot(
      points[index].x - points[index - 1].x,
      points[index].z - points[index - 1].z,
    )
  }
  return length
}

function pointAtDistance(points, distance) {
  let traveled = 0
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]
    const end = points[index]
    const dx = end.x - start.x
    const dz = end.z - start.z
    const length = Math.hypot(dx, dz)
    if (traveled + length >= distance || index === points.length - 1) {
      const ratio = length > 0 ? THREE.MathUtils.clamp((distance - traveled) / length, 0, 1) : 0
      return {
        x: start.x + dx * ratio,
        z: start.z + dz * ratio,
        heading: Math.atan2(-dx, -dz),
      }
    }
    traveled += length
  }
  return { ...points[points.length - 1], heading: 0 }
}

function material(color, roughness = 0.86) {
  return new THREE.MeshStandardMaterial({ color, roughness })
}

function createInstanced(geometry, instanceMaterial, capacity) {
  const mesh = new THREE.InstancedMesh(geometry, instanceMaterial, capacity)
  mesh.count = 0
  mesh.castShadow = true
  mesh.receiveShadow = true
  mesh.frustumCulled = false
  return mesh
}

export function createPedestrians(scene, walkwayPaths, crossings) {
  const upperGeometries = {
    shirt: new THREE.CylinderGeometry(0.15, 0.23, 0.52, 7),
    panjabi: new THREE.CylinderGeometry(0.18, 0.25, 0.78, 7),
    saree: new THREE.CylinderGeometry(0.22, 0.3, 0.82, 8),
  }
  const lowerGeometries = {
    lungi: new THREE.CylinderGeometry(0.23, 0.28, 0.48, 8),
    trousers: new THREE.CylinderGeometry(0.22, 0.19, 0.5, 6),
    saree: new THREE.CylinderGeometry(0.25, 0.3, 0.76, 8),
  }
  const upperMeshes = CLOTHING.map(({ upper, upperStyle }) => {
    const mesh = createInstanced(
      upperGeometries[upperStyle],
      material(upper),
      PEDESTRIAN_LIMIT,
    )
    scene.add(mesh)
    return mesh
  })
  const lowerMeshes = CLOTHING.map(({ lower, lowerStyle }) => {
    const mesh = createInstanced(
      lowerGeometries[lowerStyle],
      material(lower),
      PEDESTRIAN_LIMIT,
    )
    scene.add(mesh)
    return mesh
  })
  const headGeometry = new THREE.SphereGeometry(0.14, 8, 6)
  const headMesh = createInstanced(headGeometry, material(0x9b6b4c), PEDESTRIAN_LIMIT)
  const hairMesh = createInstanced(
    new THREE.SphereGeometry(0.145, 7, 5),
    material(0x262522),
    PEDESTRIAN_LIMIT,
  )
  scene.add(headMesh, hairMesh)

  const validWalkways = walkwayPaths
    .map((path) => ({ points: path.points, length: getLength(path.points) }))
    .filter((path) => path.points.length > 1 && path.length > 18)
  const walkers = []
  for (let index = 0; index < PEDESTRIAN_LIMIT; index += 1) {
    const crossingIndex = index >= PEDESTRIAN_LIMIT - 8 && crossings.length > 0
      ? index - (PEDESTRIAN_LIMIT - 8)
      : -1
    const clothing = index % CLOTHING.length
    if (crossingIndex >= 0) {
      const crossing = crossings[crossingIndex % crossings.length]
      const crossingLength = Math.hypot(
        crossing.end.x - crossing.start.x,
        crossing.end.z - crossing.start.z,
      )
      walkers.push({
        clothing,
        crossing,
        crossingLength,
        phase: (index * 0.37) % 1,
        speed: CROSSING_SPEED * (0.85 + (index % 4) * 0.08),
        position: { x: crossing.start.x, z: crossing.start.z, heading: 0 },
        isCrossing: false,
      })
      continue
    }

    if (validWalkways.length === 0) break
    const route = validWalkways[(index * 7) % validWalkways.length]
    const startDistance = ((index * 37.7) % route.length)
    const speed = WALK_SPEED * (0.8 + (index % 5) * 0.09)
    walkers.push({
      clothing,
      route,
      distance: startDistance,
      speed,
      position: pointAtDistance(route.points, startDistance),
      isCrossing: false,
    })
  }

  const upperCounts = new Array(CLOTHING.length).fill(0)
  const lowerCounts = new Array(CLOTHING.length).fill(0)
  const upperMatrices = CLOTHING.map(() => [])
  const lowerMatrices = CLOTHING.map(() => [])
  const headMatrices = []
  const hairMatrices = []
  const scratch = new THREE.Object3D()
  let elapsed = 0

  function update(delta, playerPosition) {
    elapsed += delta
    for (const list of upperMatrices) list.length = 0
    for (const list of lowerMatrices) list.length = 0
    headMatrices.length = 0
    hairMatrices.length = 0
    upperCounts.fill(0)
    lowerCounts.fill(0)

    for (const walker of walkers) {
      if (walker.crossing) {
        const crossing = walker.crossing
        const duration = Math.max(2.5, walker.crossingLength / walker.speed)
        const cycle = 11 + walker.clothing * 0.7
        const cycleTime = (elapsed + walker.phase * cycle) % cycle
        const crossingStart = cycle - duration - 1.2
        walker.isCrossing = cycleTime >= crossingStart
        const progress = walker.isCrossing
          ? THREE.MathUtils.clamp((cycleTime - crossingStart) / duration, 0, 1)
          : 0
        const from = walker.phase < 0.5 ? crossing.start : crossing.end
        const to = walker.phase < 0.5 ? crossing.end : crossing.start
        walker.position = {
          x: from.x + (to.x - from.x) * progress,
          z: from.z + (to.z - from.z) * progress,
          heading: Math.atan2(-(to.x - from.x), -(to.z - from.z)),
        }
      } else {
        walker.distance = (walker.distance + walker.speed * delta) % walker.route.length
        walker.position = pointAtDistance(walker.route.points, walker.distance)
      }

      const distance = Math.hypot(
        walker.position.x - playerPosition.x,
        walker.position.z - playerPosition.z,
      )
      if (distance > VISIBLE_RADIUS) continue

      const style = CLOTHING[walker.clothing]
      const upperIndex = upperCounts[walker.clothing]++
      const lowerIndex = lowerCounts[walker.clothing]++
      const step = Math.sin(elapsed * 7 + walker.clothing * 1.6) * 0.08
      const yaw = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        walker.position.heading,
      )
      const place = (matrixList, localPosition, localRotation = new THREE.Quaternion()) => {
        scratch.position.set(
          walker.position.x + localPosition[0],
          localPosition[1],
          walker.position.z + localPosition[2],
        )
        scratch.quaternion.copy(yaw).multiply(localRotation)
        scratch.scale.setScalar(1)
        scratch.updateMatrix()
        matrixList.push(scratch.matrix.clone())
      }
      place(upperMatrices[walker.clothing], [0, style.upperStyle === 'panjabi' ? 1.05 : 1.14, 0])
      place(lowerMatrices[walker.clothing], [0, style.lowerStyle === 'saree' ? 0.56 : 0.58, 0])
      place(headMatrices, [0, 1.68, 0])
      place(hairMatrices, [0, 1.76, 0])
      if (style.lowerStyle === 'trousers') {
        const leftLegRotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), step)
        const rightLegRotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -step)
        place(lowerMatrices[walker.clothing], [-0.1, 0.27, 0], leftLegRotation)
        place(lowerMatrices[walker.clothing], [0.1, 0.27, 0], rightLegRotation)
      }
    }

    for (let index = 0; index < upperMeshes.length; index += 1) {
      upperMeshes[index].count = upperMatrices[index].length
      lowerMeshes[index].count = lowerMatrices[index].length
      upperMatrices[index].forEach((matrix, matrixIndex) => {
        upperMeshes[index].setMatrixAt(matrixIndex, matrix)
      })
      lowerMatrices[index].forEach((matrix, matrixIndex) => {
        lowerMeshes[index].setMatrixAt(matrixIndex, matrix)
      })
      upperMeshes[index].instanceMatrix.needsUpdate = true
      lowerMeshes[index].instanceMatrix.needsUpdate = true
    }
    headMesh.count = headMatrices.length
    hairMesh.count = hairMatrices.length
    headMatrices.forEach((matrix, index) => headMesh.setMatrixAt(index, matrix))
    hairMatrices.forEach((matrix, index) => hairMesh.setMatrixAt(index, matrix))
    headMesh.instanceMatrix.needsUpdate = true
    hairMesh.instanceMatrix.needsUpdate = true
  }

  function isCrossingAhead(position, heading, distance = 18) {
    const forwardX = -Math.sin(heading)
    const forwardZ = -Math.cos(heading)
    const rightX = Math.cos(heading)
    const rightZ = -Math.sin(heading)
    return walkers.some((walker) => {
      if (!walker.crossing || !walker.isCrossing) return false
      const dx = walker.position.x - position.x
      const dz = walker.position.z - position.z
      const forwardDistance = dx * forwardX + dz * forwardZ
      const lateralDistance = Math.abs(dx * rightX + dz * rightZ)
      return forwardDistance > 0 && forwardDistance < distance && lateralDistance < 3.2
    })
  }

  function isPedestrianAhead(position, heading, distance = 18) {
    const forwardX = -Math.sin(heading)
    const forwardZ = -Math.cos(heading)
    const rightX = Math.cos(heading)
    const rightZ = -Math.sin(heading)
    return walkers.some((walker) => {
      const dx = walker.position.x - position.x
      const dz = walker.position.z - position.z
      const forwardDistance = dx * forwardX + dz * forwardZ
      const lateralDistance = Math.abs(dx * rightX + dz * rightZ)
      return forwardDistance > 0 && forwardDistance < distance && lateralDistance < 2.6
    })
  }

  return {
    update,
    isCrossingAhead,
    isPedestrianAhead,
    count: walkers.length,
  }
}
