import * as THREE from 'three'
import * as RAPIER from '@dimforge/rapier3d-compat'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createMinimap } from './minimap.js'
import { createScenery } from './scenery.js'
import {
  createVehicle,
  getVehicleSpecs,
  initializeVehiclePhysics,
} from './vehicle.js'
import { createGarages } from './garages.js'
import { createPedestrians } from './pedestrians.js'
import { createTraffic } from './traffic.js'
import { createVehicleAudio } from './vehicle-audio.js'
import { VEHICLE_CONFIG } from './vehicle-config.js'
import { ROAD_SURFACE_Y } from './road-geometry.js'

const ORIGIN_LAT = 24.365
const ORIGIN_LON = 88.6025
const METERS_PER_DEGREE_LAT = 111320
const METERS_PER_DEGREE_LON =
  METERS_PER_DEGREE_LAT * Math.cos(THREE.MathUtils.degToRad(ORIGIN_LAT))
const KEY_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
])
const CAMERA_MODES = [
  { name: 'Close chase', distance: 9, height: 4.5, targetHeight: 1.1 },
  { name: 'Far chase', distance: 19, height: 8, targetHeight: 1.2 },
  { name: 'Hood', distance: 1.6, height: 1.45, targetHeight: 1.2 },
  { name: "Driver's seat", distance: 0.3, height: 1.26, targetHeight: 1.15 },
  { name: 'Top-down', distance: 0, height: 42, targetHeight: 0 },
  { name: 'Side', distance: 15, height: 4.2, targetHeight: 1.1 },
  { name: 'Map view', distance: 0, height: 2500, targetHeight: 0 },
]
const MAP_MODE_INDEX = CAMERA_MODES.length - 1
const CHASE_MODE_INDICES = new Set([0, 1])

export function toWorldPosition(point) {
  return {
    x: (point.lon - ORIGIN_LON) * METERS_PER_DEGREE_LON,
    z: -(point.lat - ORIGIN_LAT) * METERS_PER_DEGREE_LAT,
  }
}

function getVehicleHeading(vehicleModel) {
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(
    vehicleModel.quaternion,
  )
  return Math.atan2(-forward.x, -forward.z)
}

export function getWorldBounds(elements) {
  const bounds = {
    minX: Infinity,
    maxX: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
  }
  const include = (geometry) => {
    if (!Array.isArray(geometry)) return
    for (const point of geometry) {
      if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon)) continue
      const world = toWorldPosition(point)
      bounds.minX = Math.min(bounds.minX, world.x)
      bounds.maxX = Math.max(bounds.maxX, world.x)
      bounds.minZ = Math.min(bounds.minZ, world.z)
      bounds.maxZ = Math.max(bounds.maxZ, world.z)
    }
  }

  for (const element of elements) {
    include(element.geometry)
    for (const member of element.members ?? []) include(member.geometry)
  }
  if (!Number.isFinite(bounds.minX)) {
    throw new Error('Map data does not contain usable geographic coordinates')
  }

  const padding = 32
  bounds.minX -= padding
  bounds.maxX += padding
  bounds.minZ -= padding
  bounds.maxZ += padding
  return bounds
}

function getWorldRing(points) {
  if (!Array.isArray(points) || points.length < 4) return null

  const ring = points.map(toWorldPosition)
  const first = ring[0]
  const last = ring[ring.length - 1]
  if (first.x === last.x && first.z === last.z) ring.pop()
  if (ring.length < 3) return null

  return ring
}

function createShape(ring, PathClass = THREE.Shape) {
  const shape = new PathClass()
  shape.moveTo(ring[0].x, -ring[0].z)
  for (let index = 1; index < ring.length; index += 1) {
    shape.lineTo(ring[index].x, -ring[index].z)
  }
  shape.closePath()
  return shape
}

function containsPoint(point, ring) {
  let inside = false

  for (
    let index = 0, previous = ring.length - 1;
    index < ring.length;
    previous = index, index += 1
  ) {
    const currentPoint = ring[index]
    const previousPoint = ring[previous]
    const crossesEdge =
      (currentPoint.z > point.z) !== (previousPoint.z > point.z) &&
      point.x <
        ((previousPoint.x - currentPoint.x) * (point.z - currentPoint.z)) /
          (previousPoint.z - currentPoint.z) +
          currentPoint.x

    if (crossesEdge) inside = !inside
  }

  return inside
}

function addWater(scene, elements, clipPlanes) {
  const shapes = []

  for (const way of elements) {
    if (way.type !== 'way' || !isWaterPolygon(way.tags)) continue
    const ring = getWorldRing(way.geometry)
    if (ring) shapes.push(createShape(ring))
  }

  for (const relation of elements) {
    if (
      relation.type !== 'relation' ||
      relation.tags?.type !== 'multipolygon' ||
      !isWaterPolygon(relation.tags)
    ) {
      continue
    }

    const outerRings = []
    const innerRings = []
    for (const member of relation.members ?? []) {
      const ring = getWorldRing(member.geometry)
      if (!ring) continue
      if (member.role === 'outer') outerRings.push(ring)
      if (member.role === 'inner') innerRings.push(ring)
    }

    const outerShapes = outerRings.map((ring) => createShape(ring))
    for (const innerRing of innerRings) {
      const outerIndex = outerRings.findIndex((ring) =>
        containsPoint(innerRing[0], ring),
      )
      if (outerIndex !== -1) {
        outerShapes[outerIndex].holes.push(createShape(innerRing, THREE.Path))
      }
    }
    shapes.push(...outerShapes)
  }

  if (shapes.length === 0) return

  const geometry = new THREE.ShapeGeometry(shapes)
  geometry.rotateX(-Math.PI / 2)
  geometry.translate(0, 0.04, 0)
  const material = new THREE.MeshBasicMaterial({
    color: 0x4b9fc5,
    side: THREE.DoubleSide,
    clippingPlanes: clipPlanes,
  })
  scene.add(new THREE.Mesh(geometry, material))
}

function isWaterPolygon(tags) {
  return Boolean(
    tags &&
      (tags.natural === 'water' ||
        tags.water ||
        tags.landuse === 'reservoir' ||
        tags.waterway === 'riverbank'),
  )
}

export async function initMap(container) {
  await initializeVehiclePhysics()
  const response = await fetch('/map.json')
  if (!response.ok) {
    throw new Error(`Map request failed with status ${response.status}`)
  }

  const data = await response.json()
  if (!Array.isArray(data.elements)) {
    throw new Error('Map data does not contain an elements array')
  }

  const scene = new THREE.Scene()
  const horizonColor = new THREE.Color(0xb9c7c5)
  scene.background = horizonColor
  scene.fog = new THREE.Fog(horizonColor, 210, 1350)
  const sky = createSkyDome(scene)

  const mapBounds = getWorldBounds(data.elements)
  const clipPlanes = [
    new THREE.Plane(new THREE.Vector3(1, 0, 0), -mapBounds.minX),
    new THREE.Plane(new THREE.Vector3(-1, 0, 0), mapBounds.maxX),
    new THREE.Plane(new THREE.Vector3(0, 0, 1), -mapBounds.minZ),
    new THREE.Plane(new THREE.Vector3(0, 0, -1), mapBounds.maxZ),
  ]

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(
      mapBounds.maxX - mapBounds.minX,
      mapBounds.maxZ - mapBounds.minZ,
    ),
    new THREE.MeshStandardMaterial({ color: 0x89917b, roughness: 1 }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.position.set(
    (mapBounds.minX + mapBounds.maxX) / 2,
    0,
    (mapBounds.minZ + mapBounds.maxZ) / 2,
  )
  ground.receiveShadow = true
  ground.renderOrder = 0
  ground.name = 'osm-ground'
  scene.add(ground)
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const eventQueue = new RAPIER.EventQueue(true)
  world.timestep = VEHICLE_CONFIG.physics.fixedStepSeconds
  const groundCollider = world.createCollider(
    RAPIER.ColliderDesc.cuboid(
      (mapBounds.maxX - mapBounds.minX) / 2,
      0.2,
      (mapBounds.maxZ - mapBounds.minZ) / 2,
    )
      .setTranslation(
        (mapBounds.minX + mapBounds.maxX) / 2,
      ROAD_SURFACE_Y - 0.2,
        (mapBounds.minZ + mapBounds.maxZ) / 2,
      )
      .setFriction(0.95),
  )
  groundCollider.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS)
  const scenery = createScenery(
    scene,
    data.elements,
    toWorldPosition,
    mapBounds,
  )
  for (const building of scenery.buildingColliders) {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
    body.userData = { kind: 'building' }
    const collider = world.createCollider(
      RAPIER.ColliderDesc.trimesh(building.vertices, building.indices)
        .setFriction(0.7)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
      body,
    )
    collider.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS)
  }
  for (const obstacle of scenery.roadsideColliders) {
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(
        obstacle.x,
        obstacle.y,
        obstacle.z,
      ),
    )
    body.userData = { kind: obstacle.kind }
    const collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(
        obstacle.halfWidth,
        obstacle.halfHeight,
        obstacle.halfWidth,
      )
        .setFriction(0.7)
        .setRestitution(0.25)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
      body,
    )
    collider.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS)
  }
  const garages = createGarages(
    scene,
    scenery.roads,
    toWorldPosition,
    scenery.roadSurfaceIndex,
    scenery.buildingCollisionIndex,
  )
  const pedestrians = createPedestrians(
    scene,
    scenery.walkwayPaths,
    scenery.crossings,
  )
  const traffic = createTraffic(scene, scenery.roads, world)
  addWater(scene, data.elements, clipPlanes)
  scene.add(new THREE.AmbientLight(0xffffff, 0.48))
  scene.add(new THREE.HemisphereLight(0xeaf3ff, 0x626b51, 0.9))

  const sunlight = new THREE.DirectionalLight(0xffe6c6, 2.1)
  sunlight.castShadow = true
  sunlight.shadow.mapSize.set(2048, 2048)
  sunlight.shadow.camera.left = -45
  sunlight.shadow.camera.right = 45
  sunlight.shadow.camera.top = 45
  sunlight.shadow.camera.bottom = -45
  sunlight.shadow.camera.near = 1
  sunlight.shadow.camera.far = 220
  sunlight.shadow.camera.updateProjectionMatrix()
  sunlight.shadow.bias = -0.00008
  sunlight.shadow.normalBias = 0.018
  sunlight.shadow.radius = 2
  sunlight.shadow.autoUpdate = false
  scene.add(sunlight, sunlight.target)

  const vehicle = createVehicle(scene, world, ROAD_SURFACE_Y, eventQueue)
  vehicle.setActive(false)
  const speedDisplay = document.querySelector('#speed strong')
  const cameraNameDisplay = document.querySelector('#camera-name')
  const vehicleNameDisplay = document.querySelector('#vehicle-name')
  const soundStatus = document.querySelector('#sound-status')
  const minimap = createMinimap(
    document.querySelector('#minimap'),
    document.querySelector('#minimap-mode'),
    data.elements,
    mapBounds,
    toWorldPosition,
  )
  const startScreen = document.querySelector('#start-screen')
  const pauseMenu = document.querySelector('#pause-menu')
  const garageSelect = document.querySelector('#garage-select')
  const startButton = document.querySelector('#start-game')
  const audio = createVehicleAudio((muted) => {
    soundStatus.textContent = muted ? 'MUTED' : 'ON'
  })
  for (const garage of garages) {
    const option = document.createElement('option')
    option.value = garage.id
    option.textContent = garage.name
    garageSelect.append(option)
  }
  let selectedVehicleType = 'car'
  let gameStarted = false
  let gamePaused = false
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000)
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    logarithmicDepthBuffer: true,
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.localClippingEnabled = true
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.VSMShadowMap
  renderer.shadowMap.autoUpdate = false
  container.append(renderer.domElement)

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.maxPolarAngle = Math.PI / 2
  controls.screenSpacePanning = false
  controls.zoomToCursor = true
  let cameraModeIndex = 0
  let mapTransitioning = false
  let mapTransitionElapsed = 0
  let wholeMap = false
  let roadDebugVisible = false
  let collisionThisFrame = false
  let cameraShake = 0
  controls.enabled = false
  let previousFrame = performance.now()
  const cameraTarget = new THREE.Vector3()
  const desiredCameraPosition = new THREE.Vector3()
  const desiredCameraTarget = new THREE.Vector3()
  const cameraUp = new THREE.Vector3(0, 1, 0)
  let lookYaw = 0
  let lookPitch = 0
  let dragPointerId = null
  let lastPointerX = 0
  let lastPointerY = 0
  vehicleNameDisplay.textContent = getVehicleSpecs(selectedVehicleType).label
  for (const option of document.querySelectorAll('[data-vehicle]')) {
    option.addEventListener('click', () => {
      selectedVehicleType = option.dataset.vehicle
      for (const sibling of document.querySelectorAll('[data-vehicle]')) {
        sibling.classList.toggle('selected', sibling === option)
      }
    })
  }

  function startSelectedVehicle() {
    const garage = garages.find((entry) => entry.id === garageSelect.value)
    if (!garage) throw new Error('Choose a valid garage before starting')
    selectedVehicleType = 'car'
    vehicle.select(selectedVehicleType, garage.spawn)
    vehicle.setActive(true)
    gameStarted = true
    gamePaused = false
    startScreen.hidden = true
    pauseMenu.hidden = true
    vehicleNameDisplay.textContent = getVehicleSpecs(selectedVehicleType).label
    speedDisplay.textContent = '0'
    cameraModeIndex = 0
    cameraNameDisplay.textContent = CAMERA_MODES[cameraModeIndex].name
    controls.enabled = false
    mapTransitioning = false
    cameraTarget.copy(vehicle.model.position)
    cameraTarget.y += 1.1
  }

  startButton.addEventListener('click', () => {
    audio.unlock().catch((error) => console.error('Unable to start vehicle audio:', error))
    startSelectedVehicle()
  })

  document.querySelector('#resume-game').addEventListener('click', () => {
    gamePaused = false
    pauseMenu.hidden = true
    vehicle.setActive(true)
  })

  document.querySelector('#change-vehicle').addEventListener('click', () => {
    gamePaused = false
    gameStarted = false
    vehicle.setActive(false)
    vehicle.setVisible(false)
    pauseMenu.hidden = true
    startScreen.hidden = false
  })

  startSelectedVehicle()

  cameraNameDisplay.textContent = CAMERA_MODES[cameraModeIndex].name
  scenery.updateNear(vehicle.model.position, true)

  function getSafeCameraPosition(anchor, desiredPosition) {
    const offset = desiredPosition.clone().sub(anchor)
    const distance = Math.hypot(offset.x, offset.z)
    if (distance < 0.01) return desiredPosition

    const steps = Math.ceil(distance / 0.5)
    for (let step = 0; step <= steps; step += 1) {
      const fraction = 1 - step / steps
      const candidate = anchor.clone().addScaledVector(offset, fraction)
      if (
        !scenery.buildingCollisionIndex.blocksSegment(
          anchor,
          candidate,
          0.45,
        )
      ) {
        return candidate
      }
    }

    return anchor.clone()
  }

  function getCameraPose(car) {
    const mode = CAMERA_MODES[cameraModeIndex]
    const heading = getVehicleHeading(car)
    const forward = new THREE.Vector3(-Math.sin(heading), 0, -Math.cos(heading))
    const right = new THREE.Vector3(Math.cos(heading), 0, -Math.sin(heading))
    const anchor = car.position.clone().add(new THREE.Vector3(0, 1.05, 0))
    const position = car.position.clone()
    const target = car.position.clone()

    if (cameraModeIndex === MAP_MODE_INDEX) {
      position.y += mode.height
      target.y += mode.targetHeight
      return { position, target }
    }

    if (CHASE_MODE_INDICES.has(cameraModeIndex)) {
      const back = forward
        .clone()
        .negate()
        .applyAxisAngle(cameraUp, lookYaw)
        .multiplyScalar(mode.distance * Math.cos(lookPitch))
      position.add(back)
      position.y += mode.height + mode.distance * Math.sin(lookPitch)
      target.addScaledVector(forward, 2)
      target.y += mode.targetHeight
    } else if (cameraModeIndex === 2) {
      position.addScaledVector(forward, 1.25)
      position.y += mode.height
      target.addScaledVector(forward, 30)
      target.y += mode.targetHeight
    } else if (cameraModeIndex === 3) {
      position.addScaledVector(forward, 0.15)
      position.addScaledVector(right, 0.3)
      position.y += mode.height
      target.addScaledVector(forward, 30)
      target.y += mode.targetHeight
    } else if (cameraModeIndex === 4) {
      position.y += mode.height
      target.y += mode.targetHeight
    } else {
      position.addScaledVector(right, mode.distance)
      position.y += mode.height
      target.y += mode.targetHeight
    }

    return {
      position: getSafeCameraPosition(anchor, position),
      target,
    }
  }

  function setCameraMode(index) {
    cameraModeIndex = index
    cameraNameDisplay.textContent = CAMERA_MODES[cameraModeIndex].name
    controls.enabled = false
    mapTransitioning = cameraModeIndex === MAP_MODE_INDEX
    mapTransitionElapsed = 0
    scene.fog.near = mapTransitioning ? 2000 : 210
    scene.fog.far = mapTransitioning ? 7000 : 1350
    if (mapTransitioning) {
      for (const code of KEY_CODES) vehicle.setKey(code, false)
      controls.target.copy(vehicle.model.position)
      dragPointerId = null
    } else if (!CHASE_MODE_INDICES.has(cameraModeIndex)) {
      lookYaw = 0
      lookPitch = 0
    }
  }

  const initialCameraPose = getCameraPose(vehicle.model)
  camera.position.copy(initialCameraPose.position)
  cameraTarget.copy(initialCameraPose.target)
  camera.lookAt(cameraTarget)

  renderer.domElement.addEventListener('pointerdown', (event) => {
    if (!CHASE_MODE_INDICES.has(cameraModeIndex) || event.button !== 0) return
    dragPointerId = event.pointerId
    lastPointerX = event.clientX
    lastPointerY = event.clientY
    renderer.domElement.setPointerCapture(event.pointerId)
    event.preventDefault()
  })
  renderer.domElement.addEventListener('pointermove', (event) => {
    if (event.pointerId !== dragPointerId) return
    lookYaw -= (event.clientX - lastPointerX) * 0.006
    lookPitch = THREE.MathUtils.clamp(
      lookPitch + (event.clientY - lastPointerY) * 0.004,
      -0.35,
      0.8,
    )
    lastPointerX = event.clientX
    lastPointerY = event.clientY
  })
  renderer.domElement.addEventListener('pointerup', (event) => {
    if (event.pointerId === dragPointerId) dragPointerId = null
  })
  renderer.domElement.addEventListener('pointercancel', () => {
    dragPointerId = null
  })

  function handleKeyDown(event) {
    const target = event.target
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.matches('input, textarea, select'))
    ) {
      return
    }

    if (event.repeat && event.code === 'KeyN') return
    audio.unlock().catch((error) => console.error('Unable to start vehicle audio:', error))

    if (event.code === 'Escape' && gameStarted) {
      event.preventDefault()
      gamePaused = !gamePaused
      if (gamePaused) {
        vehicle.setActive(false)
        pauseMenu.hidden = false
        for (const code of KEY_CODES) vehicle.setKey(code, false)
        audio.setHorn(false)
      } else {
        vehicle.setActive(true)
        pauseMenu.hidden = true
      }
      return
    }

    if (event.code === 'KeyN') {
      event.preventDefault()
      audio.toggleMuted()
      return
    }
    if (!gameStarted || gamePaused) return

    if (
      event.repeat &&
      (event.code === 'KeyB' ||
        event.code === 'KeyC' ||
        event.code === 'KeyM' ||
        event.code === 'KeyR' ||
        event.code === 'KeyN')
    ) {
      return
    }

    if (event.code === 'KeyR') {
      event.preventDefault()
      vehicle.reset()
      return
    }

    if (event.code === 'KeyB') {
      event.preventDefault()
      roadDebugVisible = !roadDebugVisible
      scenery.setRoadDebugVisible(roadDebugVisible)
      return
    }

    if (event.code === 'KeyC') {
      event.preventDefault()
      setCameraMode((cameraModeIndex + 1) % CAMERA_MODES.length)
      return
    }

    if (event.code === 'KeyM') {
      event.preventDefault()
      wholeMap = !wholeMap
      minimap.setWholeMap(wholeMap)
      return
    }

    if (event.code === 'KeyH') {
      event.preventDefault()
      audio.setHorn(true)
      return
    }

    if (KEY_CODES.has(event.code)) {
      event.preventDefault()
      if (cameraModeIndex !== MAP_MODE_INDEX) {
        vehicle.setKey(event.code, true)
      }
    }
  }

  function handleKeyUp(event) {
    vehicle.setKey(event.code, false)
    if (event.code === 'KeyH') audio.setHorn(false)
  }

  window.addEventListener('keydown', handleKeyDown)
  window.addEventListener('keyup', handleKeyUp)
  window.addEventListener('blur', () => {
    for (const code of KEY_CODES) vehicle.setKey(code, false)
    audio.setHorn(false)
  })

  function resize() {
    const aspect = container.clientWidth / container.clientHeight
    camera.aspect = aspect
    camera.updateProjectionMatrix()
    renderer.setSize(container.clientWidth, container.clientHeight)
    controls.update()
  }

  const resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(container)
  resize()

  renderer.setAnimationLoop(() => {
    const now = performance.now()
    const delta = Math.min(
      (now - previousFrame) / 1000,
      VEHICLE_CONFIG.physics.maxFrameDeltaSeconds,
    )
    previousFrame = now
    const drivingEnabled =
      gameStarted && !gamePaused && cameraModeIndex !== MAP_MODE_INDEX
    if (drivingEnabled) {
      traffic.update(delta, vehicle, pedestrians, camera)
      const input = vehicle.getControls()
      pedestrians.update(delta, vehicle.model.position)
      const vehicleHeading = getVehicleHeading(vehicle.model)
      const reverseHeading =
        input.reverse && vehicle.currentSpeedMps <= 0.5
          ? vehicleHeading + Math.PI
          : vehicleHeading
      input.autoBrake = pedestrians.isCrossingAhead(
        vehicle.model.position,
        reverseHeading,
      )
      const collision = vehicle.update(delta, input)
      collisionThisFrame = collision.impact
      if (collision.impact) {
        cameraShake = Math.min(
          VEHICLE_CONFIG.camera.impactShakeMaximum,
          cameraShake +
            collision.impactStrength * VEHICLE_CONFIG.camera.impactShakeScale,
        )
      }
      const car = vehicle.model
      scenery.updateNear(car.position)
      sky.position.copy(car.position)
      const shadowTexel = 90 / 2048
      const shadowX = Math.round(car.position.x / shadowTexel) * shadowTexel
      const shadowZ = Math.round(car.position.z / shadowTexel) * shadowTexel
      sunlight.position.set(shadowX - 55, car.position.y + 105, shadowZ + 65)
      sunlight.target.position.set(shadowX, car.position.y, shadowZ)
      sunlight.target.updateMatrixWorld()
      sunlight.shadow.needsUpdate = true
      renderer.shadowMap.needsUpdate = true
      const velocity = vehicle.physicsBody.linvel()
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(car.quaternion)
      const lateralSpeed = velocity.x * right.x + velocity.z * right.z
      const speed = vehicle.currentSpeedMps
      audio.update({
        speedKmh: vehicle.speedKmh,
        throttle: input.forward ? 1 : input.reverse ? -0.5 : 0,
        skid: Math.min(
          Math.abs(lateralSpeed) / 5 +
            Number(input.left || input.right) * Math.abs(speed) / 20,
          1,
        ),
        braking: input.handbrake || input.autoBrake || (input.reverse && speed > 0.5),
        impact: collisionThisFrame,
      })
    } else {
      pedestrians.update(delta, vehicle.model.position)
      audio.update({ speedKmh: 0 })
    }

    minimap.update(
      vehicle.model.position,
      getVehicleHeading(vehicle.model),
      traffic.markers,
    )

    if ((!gameStarted || gamePaused || !drivingEnabled) && !mapTransitioning) {
      controls.update()
    } else {
      const pose = getCameraPose(vehicle.model)
      desiredCameraPosition.copy(pose.position)
      desiredCameraTarget.copy(pose.target)
      const smoothing =
        1 - Math.exp(-VEHICLE_CONFIG.camera.followDamping * delta)
      camera.position.lerp(desiredCameraPosition, smoothing)
      cameraTarget.lerp(desiredCameraTarget, smoothing)
      cameraShake *= Math.exp(-VEHICLE_CONFIG.camera.impactShakeDecay * delta)
      if (cameraShake > 0.001) {
        camera.position.x += Math.sin(now * 0.065) * cameraShake
        camera.position.y += Math.cos(now * 0.083) * cameraShake * 0.6
      }
      camera.lookAt(cameraTarget)

      if (mapTransitioning) {
        mapTransitionElapsed += delta
        if (
          mapTransitionElapsed >= 2.5 ||
          camera.position.distanceTo(desiredCameraPosition) < 0.6
        ) {
          mapTransitioning = false
          controls.target.copy(cameraTarget)
          controls.enabled = true
        }
      }
    }
    speedDisplay.textContent = String(vehicle.speedKmh)
    renderer.render(scene, camera)
  })
}

function createSkyDome(scene) {
  const radius = 5000
  const geometry = new THREE.SphereGeometry(radius, 48, 32)
  const positions = geometry.getAttribute('position')
  const colors = []
  const horizon = new THREE.Color(0xd0d5cf)
  const zenith = new THREE.Color(0x75a4c8)
  const color = new THREE.Color()

  for (let index = 0; index < positions.count; index += 1) {
    const height = THREE.MathUtils.clamp(positions.getY(index) / radius, 0, 1)
    color.copy(horizon).lerp(zenith, Math.pow(height, 0.55))
    colors.push(color.r, color.g, color.b)
  }

  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  const material = new THREE.MeshBasicMaterial({
    side: THREE.BackSide,
    vertexColors: true,
    depthWrite: false,
    fog: false,
  })
  const sky = new THREE.Mesh(geometry, material)
  sky.renderOrder = -1
  sky.frustumCulled = false
  scene.add(sky)
  return sky
}
