import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import { createMinimap } from './minimap.js'
import { createScenery } from './scenery.js'
import { createVehicle } from './vehicle.js'
import { ROAD_SURFACE_Y } from './road-geometry.js'

const AMBIENT_OCCLUSION_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    resolution: { value: new THREE.Vector2(1, 1) },
    cameraNear: { value: 1 },
    cameraFar: { value: 10000 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform vec2 resolution;
    uniform float cameraNear;
    uniform float cameraFar;
    varying vec2 vUv;

    float viewDepth(float depth) {
      float z = depth * 2.0 - 1.0;
      return (2.0 * cameraNear * cameraFar) /
        (cameraFar + cameraNear - z * (cameraFar - cameraNear));
    }

    float sampleOcclusion(vec2 pixelOffset, float centerDepth) {
      vec2 uv = clamp(vUv + pixelOffset / resolution, vec2(0.0), vec2(1.0));
      float depth = texture2D(tDepth, uv).x;
      if (depth >= 0.999999) return 0.0;
      float difference = centerDepth - viewDepth(depth);
      return smoothstep(0.018, 0.16, difference) *
        (1.0 - smoothstep(0.32, 0.9, difference));
    }

    void main() {
      vec4 color = texture2D(tDiffuse, vUv);
      float depth = texture2D(tDepth, vUv).x;
      if (depth >= 0.999999) {
        gl_FragColor = color;
        return;
      }

      float centerDepth = viewDepth(depth);
      float occlusion = 0.0;
      occlusion += sampleOcclusion(vec2(1.5, 0.0), centerDepth);
      occlusion += sampleOcclusion(vec2(-1.5, 0.0), centerDepth);
      occlusion += sampleOcclusion(vec2(0.0, 1.5), centerDepth);
      occlusion += sampleOcclusion(vec2(0.0, -1.5), centerDepth);
      occlusion += sampleOcclusion(vec2(3.5, 0.0), centerDepth);
      occlusion += sampleOcclusion(vec2(-3.5, 0.0), centerDepth);
      occlusion += sampleOcclusion(vec2(0.0, 3.5), centerDepth);
      occlusion += sampleOcclusion(vec2(0.0, -3.5), centerDepth);

      float ambient = 1.0 - min(occlusion * 0.026, 0.2);
      gl_FragColor = vec4(color.rgb * ambient, color.a);
    }
  `,
}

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
  const scenery = createScenery(
    scene,
    data.elements,
    toWorldPosition,
    mapBounds,
  )
  addWater(scene, data.elements, clipPlanes)
  scene.add(new THREE.AmbientLight(0xffffff, 0.48))
  scene.add(new THREE.HemisphereLight(0xeaf3ff, 0x626b51, 0.9))

  const sunlight = new THREE.DirectionalLight(0xffe6c6, 2.1)
  sunlight.castShadow = true
  sunlight.shadow.mapSize.set(1024, 1024)
  sunlight.shadow.camera.left = -72
  sunlight.shadow.camera.right = 72
  sunlight.shadow.camera.top = 72
  sunlight.shadow.camera.bottom = -72
  sunlight.shadow.camera.near = 1
  sunlight.shadow.camera.far = 220
  sunlight.shadow.camera.updateProjectionMatrix()
  sunlight.shadow.bias = -0.00018
  sunlight.shadow.normalBias = 0.035
  sunlight.shadow.radius = 4
  sunlight.shadow.autoUpdate = false
  scene.add(sunlight, sunlight.target)

  const vehicle = createVehicle(scene, toWorldPosition, ROAD_SURFACE_Y)
  const speedDisplay = document.querySelector('#speed strong')
  const cameraNameDisplay = document.querySelector('#camera-name')
  const minimap = createMinimap(
    document.querySelector('#minimap'),
    document.querySelector('#minimap-mode'),
    data.elements,
    mapBounds,
    toWorldPosition,
  )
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

  const composer = new EffectComposer(renderer)
  composer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
  for (const target of [composer.renderTarget1, composer.renderTarget2]) {
    target.depthTexture = new THREE.DepthTexture()
    target.depthTexture.type = THREE.UnsignedIntType
    target.depthTexture.format = THREE.DepthFormat
    target.depthTexture.minFilter = THREE.NearestFilter
    target.depthTexture.magFilter = THREE.NearestFilter
  }
  composer.addPass(new RenderPass(scene, camera))
  const ambientOcclusionPass = new ShaderPass(AMBIENT_OCCLUSION_SHADER)
  ambientOcclusionPass.material.toneMapped = false
  composer.addPass(ambientOcclusionPass)
  composer.addPass(new OutputPass())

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
    const heading = car.rotation.y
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

    if (
      event.repeat &&
      (event.code === 'KeyB' ||
        event.code === 'KeyC' ||
        event.code === 'KeyM' ||
        event.code === 'KeyR')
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

    if (KEY_CODES.has(event.code)) {
      event.preventDefault()
      if (cameraModeIndex !== MAP_MODE_INDEX) {
        vehicle.setKey(event.code, true)
      }
    }
  }

  function handleKeyUp(event) {
    vehicle.setKey(event.code, false)
  }

  window.addEventListener('keydown', handleKeyDown)
  window.addEventListener('keyup', handleKeyUp)
  window.addEventListener('blur', () => {
    for (const code of KEY_CODES) vehicle.setKey(code, false)
  })

  function resize() {
    const aspect = container.clientWidth / container.clientHeight
    camera.aspect = aspect
    camera.updateProjectionMatrix()
    renderer.setSize(container.clientWidth, container.clientHeight)
    composer.setSize(container.clientWidth, container.clientHeight)
    controls.update()
  }

  const resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(container)
  resize()

  renderer.setAnimationLoop(() => {
    const now = performance.now()
    const delta = Math.min((now - previousFrame) / 1000, 0.05)
    previousFrame = now
    const drivingEnabled = cameraModeIndex !== MAP_MODE_INDEX
    if (drivingEnabled) {
      vehicle.update(
        delta,
        vehicle.getControls(),
        scenery.buildingCollisionIndex.blocks,
      )
      const car = vehicle.model
      scenery.updateNear(car.position)
      sky.position.copy(car.position)
      const shadowTexel = 144 / 1024
      const shadowX = Math.round(car.position.x / shadowTexel) * shadowTexel
      const shadowZ = Math.round(car.position.z / shadowTexel) * shadowTexel
      sunlight.position.set(shadowX - 55, car.position.y + 105, shadowZ + 65)
      sunlight.target.position.set(shadowX, car.position.y, shadowZ)
      sunlight.target.updateMatrixWorld()
      sunlight.shadow.needsUpdate = true
      renderer.shadowMap.needsUpdate = true
    }

    minimap.update(vehicle.model.position, vehicle.model.rotation.y)

    if (!drivingEnabled && !mapTransitioning) {
      controls.update()
    } else {
      const pose = getCameraPose(vehicle.model)
      desiredCameraPosition.copy(pose.position)
      desiredCameraTarget.copy(pose.target)
      const smoothing = 1 - Math.exp(-5 * delta)
      camera.position.lerp(desiredCameraPosition, smoothing)
      cameraTarget.lerp(desiredCameraTarget, smoothing)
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
    ambientOcclusionPass.uniforms.tDepth.value =
      composer.readBuffer.depthTexture
    ambientOcclusionPass.uniforms.resolution.value.set(
      composer.readBuffer.width,
      composer.readBuffer.height,
    )
    ambientOcclusionPass.uniforms.cameraNear.value = camera.near
    ambientOcclusionPass.uniforms.cameraFar.value = camera.far
    composer.render()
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
