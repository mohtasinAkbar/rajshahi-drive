import * as THREE from 'three'

const START_POSITION = { lat: 24.36515, lon: 88.5985 }
const START_HEADING = 2.86
const MAX_SPEED = 60 / 3.6
const ACCELERATION = 7
const REVERSE_ACCELERATION = 4
const BRAKE_DECELERATION = 14
const ROLLING_DECELERATION = 1.8
const STEERING_RATE = 1.8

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

  return { car, wheelAssemblies, frontWheels }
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

export function createVehicle(scene, toWorldPosition, roadSurfaceY = 0) {
  const { car: model, wheelAssemblies, frontWheels } = createCarModel()
  scene.add(model)

  const start = toWorldPosition(START_POSITION)
  const keys = new Set()
  let speed = 0

  function reset() {
    model.rotation.y = START_HEADING
    const leftLaneOffset = 0.35
    model.position.set(
      start.x - Math.cos(START_HEADING) * leftLaneOffset,
      roadSurfaceY,
      start.z + Math.sin(START_HEADING) * leftLaneOffset,
    )
    speed = 0
  }

  function moveWithCollisions(delta, blocks) {
    const movementX = -Math.sin(model.rotation.y) * speed * delta
    const movementZ = -Math.cos(model.rotation.y) * speed * delta
    const distance = Math.hypot(movementX, movementZ)
    const steps = Math.max(1, Math.ceil(distance / 0.15))
    const stepX = movementX / steps
    const stepZ = movementZ / steps

    for (let step = 0; step < steps; step += 1) {
      const next = {
        x: model.position.x + stepX,
        z: model.position.z + stepZ,
      }
      if (!blocks(next, model.rotation.y)) {
        model.position.x = next.x
        model.position.z = next.z
        continue
      }

      const xFirst = Math.abs(stepX) >= Math.abs(stepZ)
      const axes = xFirst ? ['x', 'z'] : ['z', 'x']
      let moved = false

      for (const axis of axes) {
        const candidate = {
          x: model.position.x + (axis === 'x' ? stepX : 0),
          z: model.position.z + (axis === 'z' ? stepZ : 0),
        }
        if (!blocks(candidate, model.rotation.y)) {
          model.position.x = candidate.x
          model.position.z = candidate.z
          moved = true
        }
      }

      if (!moved) {
        speed = 0
        break
      }
    }
  }

  function update(delta, controls, blocks = () => false) {
    const throttle = Number(controls.forward) - Number(controls.reverse)
    const steer = Number(controls.left) - Number(controls.right)

    if (controls.brake) {
      speed =
        Math.sign(speed) *
        Math.max(0, Math.abs(speed) - BRAKE_DECELERATION * delta)
    } else if (throttle !== 0) {
      const acceleration =
        throttle > 0 ? ACCELERATION : REVERSE_ACCELERATION
      speed += throttle * acceleration * delta
      speed = THREE.MathUtils.clamp(speed, -MAX_SPEED * 0.45, MAX_SPEED)
    } else {
      speed = THREE.MathUtils.damp(speed, 0, ROLLING_DECELERATION, delta)
    }

    if (Math.abs(speed) < 0.015) speed = 0

    if (speed !== 0 && steer !== 0) {
      const speedFactor = Math.min(Math.abs(speed) / 4, 1)
      const nextHeading =
        model.rotation.y +
        steer * STEERING_RATE * speedFactor * Math.sign(speed) * delta
      if (!blocks(model.position, nextHeading)) model.rotation.y = nextHeading
    }

    if (speed !== 0) moveWithCollisions(delta, blocks)

    for (const wheel of wheelAssemblies) {
      wheel.rotation.x += (speed * delta) / 0.335
    }
    for (const wheel of frontWheels) {
      wheel.rotation.y = steer * 0.34
    }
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
      brake: keys.has('Space'),
    }
  }

  reset()

  return {
    model,
    reset,
    setKey,
    update,
    getControls,
    get speedKmh() {
      return Math.round(Math.abs(speed) * 3.6)
    },
  }
}
