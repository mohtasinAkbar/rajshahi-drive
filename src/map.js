import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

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

const ROAD_STYLES = {
  motorway: { width: 12 },
  trunk: { width: 10 },
  primary: { width: 8 },
  secondary: { width: 7 },
  tertiary: { width: 6 },
  unclassified: { width: 4 },
  residential: { width: 4 },
  living_street: { width: 3 },
  service: { width: 3 },
  track: { width: 2 },
  path: { width: 1.5 },
  steps: { width: 1.5 },
}

function getRoadStyle(type) {
  if (ROAD_STYLES[type]) return ROAD_STYLES[type]
  if (type.endsWith('_link')) return { width: 5 }
  return { width: 2 }
}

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
  geometry.translate(0, 0.2, 0)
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

function addRoads(scene, elements) {
  const roadVertices = new Map()

  for (const way of elements) {
    const points = way.geometry
    if (!way.tags?.highway || !Array.isArray(points) || points.length < 2) continue

    const type = way.tags.highway
    const style = getRoadStyle(type)
    const vertices = roadVertices.get(type) ?? []

    for (let index = 1; index < points.length; index += 1) {
      const start = toWorldPosition(points[index - 1])
      const end = toWorldPosition(points[index])
      const dx = end.x - start.x
      const dz = end.z - start.z
      const length = Math.hypot(dx, dz)
      if (!Number.isFinite(length) || length === 0) continue

      const halfWidth = style.width / 2
      const offsetX = (-dz / length) * halfWidth
      const offsetZ = (dx / length) * halfWidth
      const startLeft = [start.x + offsetX, 0.4, start.z + offsetZ]
      const startRight = [start.x - offsetX, 0.4, start.z - offsetZ]
      const endLeft = [end.x + offsetX, 0.4, end.z + offsetZ]
      const endRight = [end.x - offsetX, 0.4, end.z - offsetZ]

      vertices.push(...startLeft, ...startRight, ...endLeft)
      vertices.push(...endLeft, ...startRight, ...endRight)
    }

    roadVertices.set(type, vertices)
  }

  for (const positions of roadVertices.values()) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(positions, 3),
    )
    geometry.computeBoundingSphere()

    const material = new THREE.MeshBasicMaterial({
      color: 0x45484a,
      side: THREE.DoubleSide,
    })
    scene.add(new THREE.Mesh(geometry, material))
  }
}

function addBuildings(scene, elements) {
  const geometriesByHeight = new Map()

  for (const way of elements) {
    if (!way.tags?.building || way.tags.building === 'no') continue
    if (!Array.isArray(way.geometry) || way.geometry.length < 4) continue

    const ring = way.geometry.map(toWorldPosition)
    if (ring.length > 2) {
      const first = ring[0]
      const last = ring[ring.length - 1]
      if (first.x === last.x && first.z === last.z) ring.pop()
    }
    if (ring.length < 3) continue

    const levels = Number(way.tags['building:levels'])
    const height = Number.isFinite(levels) && levels > 0 ? levels * 3 : 6
    const shape = new THREE.Shape()
    shape.moveTo(ring[0].x, -ring[0].z)

    for (let index = 1; index < ring.length; index += 1) {
      shape.lineTo(ring[index].x, -ring[index].z)
    }
    shape.closePath()

    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: height,
      bevelEnabled: false,
    })
    geometry.rotateX(-Math.PI / 2)
    geometry.translate(0, 0.01, 0)

    const geometries = geometriesByHeight.get(height) ?? []
    geometries.push(geometry)
    geometriesByHeight.set(height, geometries)
  }

  for (const geometries of geometriesByHeight.values()) {
    const mergedGeometry = mergeGeometries(geometries, false)
    if (!mergedGeometry) {
      throw new Error('Unable to merge building geometries')
    }

    for (const geometry of geometries) geometry.dispose()

    const material = new THREE.MeshLambertMaterial({ color: 0xd8c8ad })
    scene.add(new THREE.Mesh(mergedGeometry, material))
  }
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
  scene.background = new THREE.Color(0x78866e)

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

  addRoads(scene, data.elements)
  addBuildings(scene, data.elements)
  addWater(scene, data.elements, clipPlanes)

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(
      mapBounds.maxX - mapBounds.minX,
      mapBounds.maxZ - mapBounds.minZ,
    ),
    new THREE.MeshBasicMaterial({ color: 0x78866e }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.position.set(
    (mapBounds.minX + mapBounds.maxX) / 2,
    0,
    (mapBounds.minZ + mapBounds.maxZ) / 2,
  )
  scene.add(ground)
  scene.add(new THREE.AmbientLight(0xffffff, 1.2))
  scene.add(new THREE.HemisphereLight(0xeaf0ff, 0x62705b, 0.8))

  const sunlight = new THREE.DirectionalLight(0xfff1d8, 1.5)
  sunlight.position.set(-500, 1000, 500)
  scene.add(sunlight)

  const startTarget = toWorldPosition({ lat: 24.366, lon: 88.601 })
  const camera = new THREE.PerspectiveCamera(45, 1, 1, 10000)
  camera.position.set(startTarget.x, 400, startTarget.z + 200)
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    logarithmicDepthBuffer: true,
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.localClippingEnabled = true
  renderer.outputColorSpace = THREE.SRGBColorSpace
  container.append(renderer.domElement)

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.target.set(startTarget.x, 0, startTarget.z)
  controls.enableDamping = true
  controls.maxPolarAngle = Math.PI / 2 - 0.02
  controls.screenSpacePanning = false
  controls.zoomToCursor = true
  controls.saveState()

  function resetView() {
    controls.reset()
  }

  function handleKeyDown(event) {
    const target = event.target
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.matches('input, textarea, select'))
    ) {
      return
    }

    if (event.code === 'KeyR') {
      event.preventDefault()
      resetView()
      return
    }

    let moveX = 0
    let moveZ = 0
    if (event.code === 'KeyW' || event.code === 'ArrowUp') moveZ -= 1
    if (event.code === 'KeyS' || event.code === 'ArrowDown') moveZ += 1
    if (event.code === 'KeyA' || event.code === 'ArrowLeft') moveX -= 1
    if (event.code === 'KeyD' || event.code === 'ArrowRight') moveX += 1
    if (moveX === 0 && moveZ === 0) return

    event.preventDefault()
    const step = Math.max(5, camera.position.distanceTo(controls.target) * 0.05)
    const length = Math.hypot(moveX, moveZ)
    const movement = new THREE.Vector3(
      (moveX / length) * step,
      0,
      (moveZ / length) * step,
    )
    camera.position.add(movement)
    controls.target.add(movement)
    controls.update()
  }

  window.addEventListener('keydown', handleKeyDown)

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
    controls.update()
    renderer.render(scene, camera)
  })
}
