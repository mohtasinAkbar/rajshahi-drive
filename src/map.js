import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import { createScenery } from './scenery.js'
import { createVehicle } from './vehicle.js'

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
const MAP_BOUNDS = {
  minLat: 24.355,
  maxLat: 24.375,
  minLon: 88.59,
  maxLon: 88.615,
}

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

function toWorldPosition(point) {
  return {
    x: (point.lon - ORIGIN_LON) * METERS_PER_DEGREE_LON,
    z: -(point.lat - ORIGIN_LAT) * METERS_PER_DEGREE_LAT,
  }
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

  const topLeft = toWorldPosition({ lat: MAP_BOUNDS.maxLat, lon: MAP_BOUNDS.minLon })
  const bottomRight = toWorldPosition({ lat: MAP_BOUNDS.minLat, lon: MAP_BOUNDS.maxLon })
  const mapBounds = {
    minX: topLeft.x,
    maxX: bottomRight.x,
    minZ: topLeft.z,
    maxZ: bottomRight.z,
  }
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
  scene.add(ground)
  const scenery = createScenery(scene, data.elements, toWorldPosition)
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

  const vehicle = createVehicle(scene, toWorldPosition)
  const speedDisplay = document.querySelector('#speed strong')
  const camera = new THREE.PerspectiveCamera(45, 1, 1, 10000)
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
  let followMode = true
  controls.enabled = false
  let previousFrame = performance.now()
  const cameraTarget = new THREE.Vector3()
  const cameraOffset = new THREE.Vector3()
  scenery.updateNear(vehicle.model.position, true)

  function handleKeyDown(event) {
    const target = event.target
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.matches('input, textarea, select'))
    ) {
      return
    }

    if (event.repeat && (event.code === 'KeyC' || event.code === 'KeyR')) return

    if (event.code === 'KeyR') {
      event.preventDefault()
      vehicle.reset()
      return
    }

    if (event.code === 'KeyC') {
      event.preventDefault()
      followMode = !followMode
      controls.enabled = !followMode
      scene.fog.near = followMode ? 210 : 2000
      scene.fog.far = followMode ? 1350 : 7000
      if (!followMode) {
        for (const code of KEY_CODES) vehicle.setKey(code, false)
        controls.target.copy(vehicle.model.position)
        camera.position.set(
          vehicle.model.position.x,
          vehicle.model.position.y + 2500,
          vehicle.model.position.z,
        )
        controls.update()
      }
      return
    }

    if (KEY_CODES.has(event.code)) {
      event.preventDefault()
      if (followMode) vehicle.setKey(event.code, true)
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
    if (followMode) {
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
      cameraOffset.set(
        Math.sin(car.rotation.y) * 9,
        4.5,
        Math.cos(car.rotation.y) * 9,
      )
      camera.position.lerp(
        cameraTarget.copy(car.position).add(cameraOffset),
        1 - Math.exp(-5 * delta),
      )
      cameraTarget.set(
        car.position.x - Math.sin(car.rotation.y) * 2,
        car.position.y + 1,
        car.position.z - Math.cos(car.rotation.y) * 2,
      )
      camera.lookAt(cameraTarget)
    } else {
      controls.update()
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
