import * as THREE from 'three'
import * as RAPIER from '@dimforge/rapier3d-compat'
import { VEHICLE_CONFIG, VEHICLE_SPECS } from './vehicle-config.js'

function lerpAngle(start, end, amount) {
  const difference = Math.atan2(Math.sin(end - start), Math.cos(end - start))
  return start + difference * amount
}

function createCarModel() {
  const car = new THREE.Group()
  const wheelAssemblies = []
  const frontWheels = []
  const bodyMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x87949a,
    metalness: 0.52,
    roughness: 0.27,
    clearcoat: 0.95,
    clearcoatRoughness: 0.16,
  })
  const originalPaintColor = bodyMaterial.color.clone()
  const damagedPaintColor = new THREE.Color(0x545657)
  const glassMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x263943,
    metalness: 0.22,
    roughness: 0.16,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
    side: THREE.DoubleSide,
  })
  const rubberMaterial = new THREE.MeshStandardMaterial({
    color: 0x171a1b,
    roughness: 0.92,
  })
  const rimMaterial = new THREE.MeshStandardMaterial({
    color: 0x9ca5a6,
    metalness: 0.78,
    roughness: 0.24,
  })
  const trimMaterial = new THREE.MeshStandardMaterial({
    color: 0x22292c,
    metalness: 0.3,
    roughness: 0.42,
  })
  const headlightMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xdde8e9,
    emissive: 0x647b80,
    emissiveIntensity: 0.35,
    roughness: 0.16,
    clearcoat: 1,
  })
  const taillightMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x992d27,
    emissive: 0x4c0c08,
    emissiveIntensity: 0.3,
    roughness: 0.25,
  })
  const brakeLightMaterial = new THREE.MeshStandardMaterial({
    color: 0xd8271e,
    emissive: 0xb71912,
    emissiveIntensity: 0.25,
    roughness: 0.24,
  })
  const reverseLightMaterial = new THREE.MeshStandardMaterial({
    color: 0xe7eee7,
    emissive: 0x7d8b8b,
    emissiveIntensity: 0.25,
    roughness: 0.22,
  })
  const brakeLights = []
  const reverseLights = []

  function addProfile(points, width, material, bevelSize) {
    const shape = new THREE.Shape()
    shape.moveTo(-points[0][0], points[0][1])
    for (let index = 1; index < points.length; index += 1) {
      shape.lineTo(-points[index][0], points[index][1])
    }
    shape.closePath()

    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: width,
      bevelEnabled: true,
      bevelSegments: 2,
      bevelSize,
      bevelThickness: bevelSize,
      curveSegments: 4,
    })
    geometry.translate(0, 0, -width / 2)
    geometry.rotateY(Math.PI / 2)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.castShadow = true
    mesh.receiveShadow = true
    car.add(mesh)
  }

  function addBox(size, position, material, rotation = [0, 0, 0]) {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(size[0], size[1], size[2]),
      material,
    )
    mesh.position.set(position[0], position[1], position[2])
    mesh.rotation.set(rotation[0], rotation[1], rotation[2])
    mesh.castShadow = true
    mesh.receiveShadow = true
    car.add(mesh)
    return mesh
  }

  function addQuad(points, material) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(points.flat(), 3),
    )
    geometry.setIndex([0, 1, 2, 0, 2, 3])
    geometry.computeVertexNormals()
    const pane = new THREE.Mesh(geometry, material)
    pane.castShadow = false
    pane.receiveShadow = true
    car.add(pane)
    return pane
  }

  function addBeam(start, end, radius, material) {
    const startPoint = new THREE.Vector3(...start)
    const endPoint = new THREE.Vector3(...end)
    const direction = endPoint.clone().sub(startPoint)
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, direction.length(), 6),
      material,
    )
    mesh.position.copy(startPoint).add(endPoint).multiplyScalar(0.5)
    mesh.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      direction.normalize(),
    )
    mesh.castShadow = true
    car.add(mesh)
  }

  function addFramedPane(points) {
    addQuad(points, glassMaterial)
    const border = points.map((point) => point.map((value) => value * 1))
    const center = border.reduce(
      (sum, point) => sum.map((value, index) => value + point[index] / border.length),
      [0, 0, 0],
    )
    for (let index = 0; index < border.length; index += 1) {
      const start = border[index]
      const end = border[(index + 1) % border.length]
      const outset = (point) =>
        point.map((value, axis) => value + (value - center[axis]) * 0.025)
      addBeam(outset(start), outset(end), 0.018, trimMaterial)
    }
  }

  addProfile(
    [
      [-2, 0.39],
      [-1.96, 0.64],
      [-1.7, 0.81],
      [-0.72, 0.91],
      [0.8, 0.89],
      [1.57, 0.79],
      [1.94, 0.63],
      [2, 0.42],
      [1.9, 0.32],
      [-1.9, 0.32],
    ],
    1.76,
    bodyMaterial,
    0.025,
  )

  addProfile(
    [
      [-0.76, 0.82],
      [-0.38, 1.42],
      [0.58, 1.42],
      [1.2, 0.82],
    ],
    1.42,
    bodyMaterial,
    0.025,
  )

  addFramedPane([
    [-0.61, 1.34, -0.43],
    [0.61, 1.34, -0.43],
    [0.68, 0.96, -0.66],
    [-0.68, 0.96, -0.66],
  ])
  addFramedPane([
    [-0.6, 1.34, 0.63],
    [0.6, 1.34, 0.63],
    [0.67, 0.94, 1.08],
    [-0.67, 0.94, 1.08],
  ])

  for (const side of [-1, 1]) {
    const x = side * 0.725
    addFramedPane([
      [x, 0.98, -0.59],
      [x, 1.32, -0.34],
      [x, 1.32, 0.13],
      [x, 0.98, 0.13],
    ])
    addFramedPane([
      [x, 1.32, 0.26],
      [x, 1.32, 0.55],
      [x, 0.98, 1.01],
      [x, 0.98, 0.26],
    ])

    addBeam(
      [side * 0.88, 0.4, -0.56],
      [side * 0.88, 0.88, -0.56],
      0.009,
      trimMaterial,
    )
    addBeam(
      [side * 0.88, 0.88, -0.56],
      [side * 0.88, 0.87, 0.77],
      0.009,
      trimMaterial,
    )
    addBeam(
      [side * 0.88, 0.4, 0.77],
      [side * 0.88, 0.87, 0.77],
      0.009,
      trimMaterial,
    )

    addBox(
      [0.035, 0.12, 0.18],
      [side * 0.91, 1.06, -0.24],
      bodyMaterial,
      [0, side * 0.12, 0],
    )
    addBox(
      [0.18, 0.12, 0.25],
      [side * 0.98, 1.1, -0.25],
      glassMaterial,
    )
    addBox(
      [0.13, 0.045, 0.055],
      [side * 0.91, 0.82, 0.21],
      trimMaterial,
    )

    for (const z of [-1.22, 1.22]) {
      const steeringPivot = new THREE.Group()
      steeringPivot.position.set(side * 0.78, 0.34, z)
      car.add(steeringPivot)

      const tire = new THREE.Mesh(
        new THREE.CylinderGeometry(0.335, 0.335, 0.235, 24),
        rubberMaterial,
      )
      tire.rotation.z = Math.PI / 2
      tire.castShadow = true
      steeringPivot.add(tire)

      const rim = new THREE.Mesh(
        new THREE.CylinderGeometry(0.22, 0.22, 0.25, 20),
        rimMaterial,
      )
      rim.rotation.z = Math.PI / 2
      rim.castShadow = true
      steeringPivot.add(rim)

      for (const face of [-1, 1]) {
        const outerX = face * 0.132
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(0.205, 0.025, 7, 20),
          trimMaterial,
        )
        ring.rotation.y = Math.PI / 2
        ring.position.x = outerX
        steeringPivot.add(ring)

        const hub = new THREE.Mesh(
          new THREE.CylinderGeometry(0.074, 0.074, 0.035, 12),
          trimMaterial,
        )
        hub.rotation.z = Math.PI / 2
        hub.position.x = outerX
        steeringPivot.add(hub)

        for (let spoke = 0; spoke < 5; spoke += 1) {
          const angle = (spoke / 5) * Math.PI * 2
          addWheelSpoke(steeringPivot, outerX, angle, rimMaterial)
        }
      }

      steeringPivot.traverse((part) => {
        if (part.isMesh) part.castShadow = true
      })
      if (z < 0) frontWheels.push(steeringPivot)
      wheelAssemblies.push(steeringPivot)
    }
  }

  addBox([1.82, 0.15, 0.16], [0, 0.43, -1.97], trimMaterial)
  addBox([1.82, 0.15, 0.16], [0, 0.43, 1.97], trimMaterial)
  addBox([0.63, 0.22, 0.045], [0, 0.69, -1.94], trimMaterial)
  addBox([0.52, 0.12, 0.06], [0, 0.63, 1.94], trimMaterial)

  for (const x of [-0.6, 0.6]) {
    addBox([0.4, 0.2, 0.07], [x, 0.71, -1.91], trimMaterial)
    addBox([0.33, 0.13, 0.035], [x, 0.73, -1.96], headlightMaterial)
    addBox([0.37, 0.24, 0.07], [x, 0.68, 1.91], trimMaterial)
    addBox([0.31, 0.18, 0.035], [x, 0.69, 1.96], taillightMaterial)
    brakeLights.push(addBox([0.24, 0.12, 0.028], [x, 0.69, 1.99], brakeLightMaterial))
    reverseLights.push(addBox([0.11, 0.09, 0.03], [x, 0.54, 1.99], reverseLightMaterial))
    addBox(
      [0.26, 0.045, 0.035],
      [x, 0.58, 1.96],
      new THREE.MeshStandardMaterial({ color: 0xd6a34d, roughness: 0.42 }),
    )
  }

  for (let slat = 0; slat < 4; slat += 1) {
    addBox(
      [0.47, 0.018, 0.02],
      [0, 0.62 + slat * 0.043, -1.975],
      rimMaterial,
    )
  }

  addBox([0.7, 0.18, 0.035], [0, 0.48, -2.035], glassMaterial)
  addBox([0.7, 0.18, 0.035], [0, 0.48, 2.035], glassMaterial)
  addBox([0.56, 0.09, 0.025], [0, 0.49, -2.058], rimMaterial)
  addBox([0.56, 0.09, 0.025], [0, 0.49, 2.058], rimMaterial)

  for (const side of [-1, 1]) {
    const doorPoints = [
      [side * 0.89, 0.4, -0.53],
      [side * 0.89, 0.86, -0.53],
      [side * 0.89, 0.86, 0.76],
      [side * 0.89, 0.4, 0.76],
    ]
    for (let index = 0; index < doorPoints.length; index += 1) {
      addBeam(
        doorPoints[index],
        doorPoints[(index + 1) % doorPoints.length],
        0.008,
        trimMaterial,
      )
    }

    for (const z of [-0.05, 0.98]) {
      addBox([0.13, 0.025, 0.035], [side * 0.91, 0.78, z], rimMaterial)
    }
  }

  addBox([1.15, 0.1, 1.7], [0, 0.57, 0.18], trimMaterial)
  for (const x of [-0.36, 0.36]) {
    for (const z of [-0.32, 0.52]) {
      addBox([0.48, 0.16, 0.46], [x, 0.73, z], trimMaterial)
      addBox([0.46, 0.62, 0.13], [x, 1.04, z + 0.13], trimMaterial)
    }
  }

  car.traverse((part) => {
    if (part.isMesh) {
      part.castShadow = true
      part.receiveShadow = true
    }
  })

  return {
    car,
    wheelAssemblies,
    frontWheels,
    setBraking(enabled) {
      brakeLightMaterial.emissiveIntensity = enabled ? 2.2 : 0.25
    },
    setReversing(enabled) {
      reverseLightMaterial.emissiveIntensity = enabled ? 1.7 : 0.25
    },
    setDamage(amount) {
      bodyMaterial.color.copy(originalPaintColor).lerp(damagedPaintColor, amount)
      bodyMaterial.roughness = 0.27 + amount * 0.35
    },
    setHorn() {},
  }
}

function addWheelSpoke(parent, x, angle, material) {
  const spoke = new THREE.Mesh(
    new THREE.BoxGeometry(0.032, 0.14, 0.045),
    material,
  )
  spoke.position.set(
    x,
    Math.sin(angle) * 0.095,
    Math.cos(angle) * 0.095,
  )
  spoke.rotation.x = angle
  parent.add(spoke)
}

function makeSharedWheel(parent, radius, width, material, rimMaterial) {
  const wheel = new THREE.Group()
  const tire = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, width, 20),
    material,
  )
  tire.rotation.z = Math.PI / 2
  tire.castShadow = true
  wheel.add(tire)
  const rim = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.58, radius * 0.58, width * 1.04, 16),
    rimMaterial,
  )
  rim.rotation.z = Math.PI / 2
  rim.castShadow = true
  wheel.add(rim)
  const hub = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.19, radius * 0.19, width * 1.1, 12),
    rimMaterial,
  )
  hub.rotation.z = Math.PI / 2
  wheel.add(hub)
  parent.add(wheel)
  return wheel
}

function createMotorcycleModel() {
  const model = new THREE.Group()
  const wheels = []
  const frontWheels = []
  const frame = new THREE.MeshStandardMaterial({ color: 0x343b3c, metalness: 0.65, roughness: 0.32 })
  const paint = new THREE.MeshPhysicalMaterial({
    color: 0x29725f,
    metalness: 0.42,
    roughness: 0.24,
    clearcoat: 0.9,
  })
  const rubber = new THREE.MeshStandardMaterial({ color: 0x151819, roughness: 0.94 })
  const alloy = new THREE.MeshStandardMaterial({ color: 0xaab3b2, metalness: 0.8, roughness: 0.22 })
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x29383d, roughness: 0.18, clearcoat: 1 })
  const addBox = (size, position, material) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material)
    mesh.position.set(...position)
    mesh.castShadow = true
    mesh.receiveShadow = true
    model.add(mesh)
    return mesh
  }
  const addBeam = (start, end, radius, material) => {
    const from = new THREE.Vector3(...start)
    const to = new THREE.Vector3(...end)
    const direction = to.clone().sub(from)
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, direction.length(), 8),
      material,
    )
    beam.position.copy(from).add(to).multiplyScalar(0.5)
    beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize())
    beam.castShadow = true
    model.add(beam)
  }

  for (const z of [-0.83, 0.88]) {
    const pivot = new THREE.Group()
    pivot.position.set(0, 0.31, z)
    makeSharedWheel(pivot, 0.31, 0.13, rubber, alloy)
    model.add(pivot)
    wheels.push(pivot)
    if (z < 0) frontWheels.push(pivot)
  }

  addBeam([0, 0.34, -0.75], [0, 0.65, 0.2], 0.045, frame)
  addBeam([0, 0.33, 0.82], [0, 0.65, 0.2], 0.045, frame)
  addBeam([0, 0.68, 0.25], [0, 0.43, 0.78], 0.045, frame)
  addBox([0.3, 0.16, 0.72], [0, 0.67, 0.2], paint)
  const tank = new THREE.Mesh(new THREE.SphereGeometry(0.23, 12, 8), paint)
  tank.scale.set(0.78, 0.72, 1.25)
  tank.position.set(0, 0.86, -0.04)
  tank.castShadow = true
  model.add(tank)
  addBox([0.3, 0.12, 0.48], [0, 0.91, 0.42], frame)
  addBox([0.32, 0.11, 0.45], [0, 1.02, 0.3], paint)
  addBeam([-0.34, 0.9, -0.7], [0.34, 0.9, -0.7], 0.028, frame)
  addBeam([0, 0.9, -0.7], [0, 0.4, -0.86], 0.035, frame)
  addBox([0.26, 0.24, 0.16], [0, 0.88, -0.88], glass)
  addBeam([-0.2, 0.43, 0.75], [0.2, 0.43, 0.75], 0.025, frame)
  const riderBody = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.18, 0.44, 3, 8),
    new THREE.MeshStandardMaterial({ color: 0x8c4c39, roughness: 0.86 }),
  )
  riderBody.position.set(0, 1.18, 0.38)
  riderBody.rotation.x = -0.24
  riderBody.castShadow = true
  model.add(riderBody)
  const helmet = new THREE.Mesh(
    new THREE.SphereGeometry(0.16, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0xd6c45f, roughness: 0.4 }),
  )
  helmet.position.set(0, 1.52, 0.06)
  helmet.castShadow = true
  model.add(helmet)

  return {
    car: model,
    wheelAssemblies: wheels,
    frontWheels,
    setBraking() {},
    setReversing() {},
  }
}

function createRickshawModel() {
  const model = new THREE.Group()
  const wheels = []
  const frontWheels = []
  const chassis = new THREE.MeshStandardMaterial({ color: 0x343b38, metalness: 0.35, roughness: 0.62 })
  const paint = new THREE.MeshPhysicalMaterial({
    color: 0xd1a43d,
    metalness: 0.28,
    roughness: 0.3,
    clearcoat: 0.8,
  })
  const canopy = new THREE.MeshStandardMaterial({ color: 0x287a63, roughness: 0.72 })
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x344c50, roughness: 0.2, clearcoat: 1 })
  const rubber = new THREE.MeshStandardMaterial({ color: 0x171a1a, roughness: 0.92 })
  const alloy = new THREE.MeshStandardMaterial({ color: 0x9ca5a3, metalness: 0.72, roughness: 0.3 })
  const addBox = (size, position, material) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material)
    mesh.position.set(...position)
    mesh.castShadow = true
    mesh.receiveShadow = true
    model.add(mesh)
    return mesh
  }

  for (const [index, [x, z]] of [[0, [0, -0.92]], [1, [-0.54, 0.85]], [2, [0.54, 0.85]]].entries()) {
    const pivot = new THREE.Group()
    pivot.position.set(x, 0.3, z)
    makeSharedWheel(pivot, 0.31, 0.17, rubber, alloy)
    model.add(pivot)
    wheels.push(pivot)
    if (index === 0) frontWheels.push(pivot)
  }

  addBox([1.25, 0.26, 2.45], [0, 0.55, 0.02], paint)
  addBox([1.28, 0.54, 1.18], [0, 0.91, 0.46], chassis)
  addBox([1.05, 0.45, 0.08], [0, 1.05, -0.67], glass)
  addBox([1.36, 0.12, 1.58], [0, 1.62, 0.19], canopy)
  addBox([1.34, 0.56, 0.08], [0, 1.31, 0.93], canopy)
  addBox([0.08, 0.5, 1.25], [-0.62, 1.31, 0.16], canopy)
  addBox([0.08, 0.5, 1.25], [0.62, 1.31, 0.16], canopy)
  addBox([0.85, 0.12, 0.56], [0, 0.91, 0.28], new THREE.MeshStandardMaterial({ color: 0x544538 }))
  addBox([0.2, 0.16, 0.04], [-0.43, 0.78, -1.26], new THREE.MeshStandardMaterial({ color: 0xe7eee7, emissive: 0x687777 }))
  addBox([0.2, 0.16, 0.04], [0.43, 0.78, -1.26], new THREE.MeshStandardMaterial({ color: 0xe7eee7, emissive: 0x687777 }))
  addBox([0.22, 0.16, 0.04], [-0.42, 0.7, 1.26], new THREE.MeshStandardMaterial({ color: 0xb82219, emissive: 0x48100d }))
  addBox([0.22, 0.16, 0.04], [0.42, 0.7, 1.26], new THREE.MeshStandardMaterial({ color: 0xb82219, emissive: 0x48100d }))

  return {
    car: model,
    wheelAssemblies: wheels,
    frontWheels,
    setBraking() {},
    setReversing() {},
  }
}

export async function initializeVehiclePhysics() {
  await RAPIER.init()
}

export function getVehicleSpecs(type) {
  return VEHICLE_SPECS[type] ?? VEHICLE_SPECS.car
}

export function createVehicle(scene, world, roadSurfaceY = 0, eventQueue = null) {
  const keys = new Set()
  let selectedType = 'car'
  let specification = VEHICLE_SPECS.car
  let root = new THREE.Group()
  root.visible = false
  let visual
  let wheelAssemblies = []
  let frontWheels = []
  let lights = { setBraking() {}, setReversing() {} }
  let chassis = null
  let chassisCollider = null
  let controller = null
  let active = false
  let physicsAccumulator = 0
  let engineForceState = 0
  let damage = 0
  let lastCollision = null
  let impactLogCooldown = 0
  let stopDiagnosticElapsed = 0
  let stopDiagnosticReported = false
  let hasMovedSinceReset = false
  let previousRenderState = null
  let currentRenderState = null
  let spawn = { x: 0, z: 0, heading: 0 }

  function removeCurrentVehicle() {
    if (controller) {
      world.removeVehicleController(controller)
      controller = null
    }
    if (chassis) {
      world.removeRigidBody(chassis)
      chassis = null
      chassisCollider = null
    }
    scene.remove(root)
  }

  function select(type, spawnPoint) {
    const specs = VEHICLE_SPECS[type]
    if (!specs) throw new Error(`Unknown vehicle type: ${type}`)
    if (!spawnPoint || !Number.isFinite(spawnPoint.x) || !Number.isFinite(spawnPoint.z)) {
      throw new Error('A valid road-side spawn point is required')
    }
    removeCurrentVehicle()
    selectedType = type
    specification = specs
    spawn = { ...spawnPoint }
    physicsAccumulator = 0
    engineForceState = 0
    damage = 0
    lastCollision = null
    impactLogCooldown = 0
    stopDiagnosticElapsed = 0
    stopDiagnosticReported = false
    hasMovedSinceReset = false
    keys.clear()

    const visualData =
      type === 'motorcycle'
        ? createMotorcycleModel()
        : type === 'rickshaw'
          ? createRickshawModel()
          : createCarModel()
    visual = visualData.car
    wheelAssemblies = visualData.wheelAssemblies
    frontWheels = visualData.frontWheels
    lights = visualData
    visual.position.y = -specification.bodyOffsetY
    root = new THREE.Group()
    root.add(visual)
    scene.add(root)

    const chassisY = roadSurfaceY + specification.bodyOffsetY
    root.position.set(spawn.x, chassisY, spawn.z)
    root.rotation.y = spawn.heading
    const rotation = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      spawn.heading,
    )
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, chassisY, spawn.z)
      .setRotation(rotation)
      .setLinearDamping(0.08)
      .setAngularDamping(specification.angularDamping)
      .setCanSleep(false)
      .setCcdEnabled(true)
    chassis = world.createRigidBody(bodyDesc)
    chassis.setAdditionalMass(specification.mass, true)
    const shape = RAPIER.ColliderDesc.roundCuboid(
      specification.width / 2,
      specification.bodyHalfHeight,
      specification.length / 2,
      type === 'car' ? 0.1 : 0.07,
    )
      .setTranslation(
        0,
        roadSurfaceY + 0.25 + specification.bodyHalfHeight - chassisY,
        0,
      )
      .setFriction(0.8)
      .setRestitution(VEHICLE_CONFIG.collision.restitution)
    chassisCollider = world.createCollider(shape, chassis)
    chassisCollider.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS)

    controller = world.createVehicleController(chassis)
    controller.indexUpAxis = 1
    controller.setIndexForwardAxis = 2
    const wheelVisualOffset = specification.bodyOffsetY
    for (let index = 0; index < specification.wheelLayout.length; index += 1) {
      const [x, z, isFront] = specification.wheelLayout[index]
      const connectionY =
        roadSurfaceY +
        specification.wheelRadius +
        specification.suspension -
        chassisY
      controller.addWheel(
        { x, y: connectionY, z },
        { x: 0, y: -1, z: 0 },
        { x: -1, y: 0, z: 0 },
        specification.suspension,
        specification.wheelRadius,
      )
      controller.setWheelSuspensionStiffness(index, specification.suspensionStiffness)
      controller.setWheelSuspensionCompression(index, specification.suspensionCompression)
      controller.setWheelSuspensionRelaxation(index, specification.suspensionRelaxation)
      controller.setWheelMaxSuspensionTravel(index, specification.suspensionTravel)
      controller.setWheelMaxSuspensionForce(
        index,
        (specification.mass * 9.81 * specification.maxSuspensionForceMultiplier) /
          specification.wheelLayout.length,
      )
      controller.setWheelFrictionSlip(index, specification.tireGrip)
      controller.setWheelSideFrictionStiffness(index, specification.tireGrip)
      const wheel = wheelAssemblies[index]
      if (wheel) {
        wheel.position.set(x, 0.34 - wheelVisualOffset, z)
        wheel.userData.isFront = isFront
      }
    }

    active = true
    root.visible = true
    if (lights.setDamage) lights.setDamage(0)
    currentRenderState = captureRenderState()
    previousRenderState = currentRenderState
    syncVisuals(1)
  }

  function captureRenderState() {
    const position = chassis.translation()
    const rotation = chassis.rotation()
    const wheels = Array.from(
      { length: controller.numWheels() },
      (_, index) => {
        const contact = controller.wheelContactPoint(index)
        const normal = controller.wheelContactNormal(index)
        return {
          center:
            contact && normal
              ? new THREE.Vector3(
                  contact.x + normal.x * specification.wheelRadius,
                  contact.y + normal.y * specification.wheelRadius,
                  contact.z + normal.z * specification.wheelRadius,
                )
              : null,
          rotation: controller.wheelRotation(index) ?? 0,
          steering: controller.wheelSteering(index) ?? 0,
        }
      },
    )
    return {
      position: new THREE.Vector3(position.x, position.y, position.z),
      rotation: new THREE.Quaternion(
        rotation.x,
        rotation.y,
        rotation.z,
        rotation.w,
      ),
      wheels,
    }
  }

  function syncVisuals(alpha = 1) {
    if (!chassis || !controller) return
    if (!currentRenderState) {
      currentRenderState = captureRenderState()
      previousRenderState = currentRenderState
    }
    const previous = previousRenderState ?? currentRenderState
    root.position.copy(previous.position).lerp(currentRenderState.position, alpha)
    root.quaternion
      .copy(previous.rotation)
      .slerp(currentRenderState.rotation, alpha)
    root.updateMatrixWorld(true)

    for (let index = 0; index < wheelAssemblies.length; index += 1) {
      const wheel = wheelAssemblies[index]
      const from = previous.wheels[index]
      const to = currentRenderState.wheels[index]
      let center = null
      if (from.center && to.center) {
        center = from.center.clone().lerp(to.center, alpha)
      } else if (to.center) {
        center = to.center.clone()
      } else if (from.center) {
        center = from.center.clone()
      }
      if (center) wheel.position.copy(visual.worldToLocal(center))
      wheel.rotation.x = lerpAngle(from.rotation, to.rotation, alpha)
      if (wheel.userData.isFront) {
        wheel.rotation.y = lerpAngle(from.steering, to.steering, alpha)
      }
    }
    visual.updateMatrixWorld(true)
  }

  function moveToward(current, target, distance) {
    if (Math.abs(target - current) <= distance) return target
    return current + Math.sign(target - current) * distance
  }

  function update(delta, input) {
    if (!active || !chassis || !controller) {
      return { impact: false, impactStrength: 0 }
    }
    const fixedStep = VEHICLE_CONFIG.physics.fixedStepSeconds
    const carTuning = VEHICLE_CONFIG.car
    const reverseEngagementSpeed = carTuning.reverseEngagementSpeed
    const forceScale = specification.engineForce / VEHICLE_SPECS.car.engineForce
    const engineForceRise = carTuning.engineForceRise * forceScale
    const engineForceFall = carTuning.engineForceFall * forceScale
    const reverseForceRise = carTuning.reverseForceRise * forceScale
    const reverseForceFall = carTuning.reverseForceFall * forceScale
    const bothDirections = input.forward && input.reverse
    const steerInput = Number(input.left) - Number(input.right)
    const speedKmh = Math.abs(-controller.currentVehicleSpeed()) * 3.6
    const steerReduction = THREE.MathUtils.clamp(1 - speedKmh / 135, 0.28, 1)
    const steering = steerInput * specification.steerAngle * steerReduction

    physicsAccumulator += Math.max(0, delta)
    impactLogCooldown = Math.max(0, impactLogCooldown - delta)
    const stepCount = Math.floor(physicsAccumulator / fixedStep)
    physicsAccumulator -= stepCount * fixedStep
    world.timestep = fixedStep
    let impactStrength = 0
    let impactKind = null

    for (let step = 0; step < stepCount; step += 1) {
      previousRenderState = currentRenderState ?? captureRenderState()
      const speed = -controller.currentVehicleSpeed()
      const brakingForDirection =
        (input.forward && speed < -reverseEngagementSpeed) ||
        (input.reverse && speed > reverseEngagementSpeed) ||
        bothDirections
      const shouldReverse =
        input.reverse && !input.forward && speed <= reverseEngagementSpeed
      const shouldAccelerate =
        input.forward && !input.reverse && speed >= -reverseEngagementSpeed
      const targetEngineForce = shouldReverse
        ? specification.reverseForce
        : shouldAccelerate
          ? -specification.engineForce
          : 0
      const forceRiseRate =
        targetEngineForce > 0 ? reverseForceRise : engineForceRise
      const forceFallRate =
        targetEngineForce > 0 ? reverseForceFall : engineForceFall
      const forceRate =
        Math.abs(targetEngineForce) > Math.abs(engineForceState)
          ? forceRiseRate
          : forceFallRate
      engineForceState = moveToward(
        engineForceState,
        targetEngineForce,
        forceRate * fixedStep,
      )
      const serviceBrake = brakingForDirection || input.autoBrake
      const handbrake = input.handbrake

      for (let index = 0; index < controller.numWheels(); index += 1) {
        const wheelIsFront = specification.wheelLayout[index][2]
        const driven = specification.rearWheelDrive ? !wheelIsFront : true
        controller.setWheelSteering(index, wheelIsFront ? steering : 0)
        controller.setWheelEngineForce(
          index,
          driven && !serviceBrake && !handbrake ? engineForceState : 0,
        )
        const wheelBrake = handbrake
          ? wheelIsFront
            ? 0
            : specification.brakeForce * 1.8
          : serviceBrake
            ? specification.brakeForce
            : !input.forward && !input.reverse
              ? specification.brakeForce * 0.035
              : 0
        controller.setWheelBrake(index, wheelBrake)
      }

      const previousVelocity = chassis.linvel()
      if (selectedType === 'motorcycle') stabilizeMotorcycle(fixedStep)
      controller.updateVehicle(fixedStep)
      if (eventQueue) world.step(eventQueue)
      else world.step()

      if (eventQueue) {
        eventQueue.drainCollisionEvents((firstHandle, secondHandle, started) => {
          if (!started) return
          const firstCollider = world.getCollider(firstHandle)
          const secondCollider = world.getCollider(secondHandle)
          const playerIsFirst = firstCollider?.handle === chassisCollider.handle
          const playerIsSecond = secondCollider?.handle === chassisCollider.handle
          if (!playerIsFirst && !playerIsSecond) return
          const obstacleCollider = playerIsFirst ? secondCollider : firstCollider
          const obstacleBody = obstacleCollider?.parent()
          const obstacleData = obstacleBody?.userData
          const kind =
            obstacleData &&
            typeof obstacleData === 'object' &&
            'kind' in obstacleData
              ? obstacleData.kind
              : null
          if (!kind || kind === 'ground') return

          const obstacleVelocity = obstacleBody?.linvel() ?? {
            x: 0,
            y: 0,
            z: 0,
          }
          const relativeSpeed = Math.hypot(
            previousVelocity.x - obstacleVelocity.x,
            previousVelocity.y - obstacleVelocity.y,
            previousVelocity.z - obstacleVelocity.z,
          )
          if (relativeSpeed > impactStrength) {
            impactStrength = relativeSpeed
            impactKind = kind
          }
          lastCollision = { kind, speed: relativeSpeed }
        })
      }
      currentRenderState = captureRenderState()
    }

    const newImpact = impactStrength > 1.5 && impactLogCooldown === 0
    if (newImpact) {
      impactLogCooldown = 0.5
      if (impactStrength >= VEHICLE_CONFIG.collision.damageSpeedThreshold) {
        const damageAmount =
          ((impactStrength - VEHICLE_CONFIG.collision.damageSpeedThreshold) /
            (VEHICLE_CONFIG.collision.damageSpeedForMaximum -
              VEHICLE_CONFIG.collision.damageSpeedThreshold)) *
          VEHICLE_CONFIG.collision.damagePerImpact
        damage = THREE.MathUtils.clamp(damage + damageAmount, 0, 1)
        if (lights.setDamage) lights.setDamage(damage)
      }
    }

    const rotation = chassis.rotation()
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(
      new THREE.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w),
    )
    const linearVelocity = chassis.linvel()
    const forwardSpeed =
      linearVelocity.x * forward.x +
      linearVelocity.y * forward.y +
      linearVelocity.z * forward.z
    const maxForward = specification.maxSpeed / 3.6
    const maxReverse = specification.maxReverseSpeed / 3.6
    if (forwardSpeed > maxForward || forwardSpeed < -maxReverse) {
      const limit = forwardSpeed > 0 ? maxForward : -maxReverse
      const correction = forwardSpeed - limit
      chassis.setLinvel(
        {
          x: linearVelocity.x - forward.x * correction,
          y: linearVelocity.y,
          z: linearVelocity.z - forward.z * correction,
        },
        true,
      )
    }

    const speed = -controller.currentVehicleSpeed()
    const brakingForLights =
      input.handbrake ||
      input.autoBrake ||
      (input.forward && speed < -reverseEngagementSpeed) ||
      (input.reverse && speed > reverseEngagementSpeed)
    lights.setBraking(brakingForLights)
    lights.setReversing(
      input.reverse && !input.forward && speed <= reverseEngagementSpeed,
    )

    if (Math.abs(speed) > 1) {
      hasMovedSinceReset = true
      stopDiagnosticElapsed = 0
      stopDiagnosticReported = false
    } else if (
      hasMovedSinceReset &&
      (input.forward || input.reverse) &&
      !input.handbrake &&
      !input.autoBrake &&
      !bothDirections
    ) {
      stopDiagnosticElapsed += delta
      if (
        stopDiagnosticElapsed >= carTuning.stopDiagnosticDelaySeconds &&
        !stopDiagnosticReported
      ) {
        stopDiagnosticReported = true
        const velocity = chassis.linvel()
        const wheels = Array.from(
          { length: controller.numWheels() },
          (_, index) => ({
            grounded: Boolean(controller.wheelContactPoint(index)),
            suspensionForce: controller.wheelSuspensionForce(index),
            engineForce: controller.wheelEngineForce(index),
            brakeForce: controller.wheelBrake(index),
          }),
        )
        console.warn(
          '[vehicle-stop]',
          JSON.stringify({
            position: chassis.translation(),
            speedMps: speed,
            wheels,
            engineForce: engineForceState,
            brakeForce: wheels.map((wheel) => wheel.brakeForce),
            input,
            collisions: lastCollision ? [lastCollision] : [],
            sleeping: chassis.isSleeping(),
            finite: [
              chassis.translation().x,
              chassis.translation().y,
              chassis.translation().z,
              velocity.x,
              velocity.y,
              velocity.z,
              engineForceState,
              ...wheels.flatMap((wheel) => [
                wheel.suspensionForce,
                wheel.engineForce,
                wheel.brakeForce,
              ]),
            ].every(Number.isFinite),
          }),
        )
      }
    } else {
      stopDiagnosticElapsed = 0
    }

    if (newImpact) {
      const wheels = Array.from(
        { length: controller.numWheels() },
        (_, index) => {
          const contact = controller.wheelContactPoint(index)
          return {
            grounded: Boolean(contact),
            suspensionForce: controller.wheelSuspensionForce(index),
            engineForce: controller.wheelEngineForce(index),
            brakeForce: controller.wheelBrake(index),
          }
        },
      )
      const velocity = chassis.linvel()
      console.info(
        '[vehicle-impact]',
        JSON.stringify({
          kind: impactKind,
          position: chassis.translation(),
          speedMps: impactStrength,
          wheels,
          input,
          sleeping: chassis.isSleeping(),
          finite: [
            chassis.translation().x,
            chassis.translation().y,
            chassis.translation().z,
            velocity.x,
            velocity.y,
            velocity.z,
            ...wheels.flatMap((wheel) => [
              wheel.suspensionForce,
              wheel.engineForce,
              wheel.brakeForce,
            ]),
          ].every(Number.isFinite),
        }),
      )
    }

    const alpha = physicsAccumulator / fixedStep
    syncVisuals(alpha)
    return {
      impact: newImpact,
      impactStrength,
      impactKind,
    }
  }

  function typeOfVehicle() {
    return selectedType
  }

  function stabilizeMotorcycle(delta) {
    if (!chassis) return
    const rotation = chassis.rotation()
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(
      new THREE.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w),
    )
    const correction = up.clone().cross(new THREE.Vector3(0, 1, 0))
    chassis.applyTorqueImpulse(
      {
        x: correction.x * specification.mass * delta * 8,
        y: 0,
        z: correction.z * specification.mass * delta * 8,
      },
      true,
    )
  }

  function setKey(code, pressed) {
    if (pressed) keys.add(code)
    else keys.delete(code)
  }

  function getControls() {
    return {
      forward: keys.has('KeyW') || keys.has('ArrowUp'),
      reverse: keys.has('KeyS') || keys.has('ArrowDown'),
      left: keys.has('KeyA') || keys.has('ArrowLeft'),
      right: keys.has('KeyD') || keys.has('ArrowRight'),
      handbrake: keys.has('Space'),
    }
  }

  function reset() {
    if (!chassis) return
    const wasActive = active
    select(selectedType, spawn)
    active = wasActive
  }

  return {
    select,
    reset,
    setKey,
    update,
    getControls,
    setActive(enabled) {
      active = enabled
      if (!enabled && chassis) {
        physicsAccumulator = 0
        chassis.setLinvel({ x: 0, y: 0, z: 0 }, true)
        chassis.setAngvel({ x: 0, y: 0, z: 0 }, true)
      }
    },
    setVisible(visible) {
      root.visible = visible
    },
    get model() {
      return root
    },
    get type() {
      return selectedType
    },
    get speedKmh() {
      if (!chassis || !controller) return 0
      const speed = -controller.currentVehicleSpeed()
      const maxDisplaySpeed =
        speed < 0 ? specification.maxReverseSpeed : specification.maxSpeed
      return Math.min(maxDisplaySpeed, Math.round(Math.abs(speed) * 3.6))
    },
    get currentSpeedMps() {
      return chassis && controller ? -controller.currentVehicleSpeed() : 0
    },
    get dimensions() {
      return { width: specification.width, length: specification.length }
    },
    get physicsBody() {
      return chassis
    },
    get isActive() {
      return active
    },
  }
}
