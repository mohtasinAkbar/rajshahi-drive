import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { createBuildingCollisionIndex } from './collision.js'
import {
  addRoads,
  buildRoadGeometry,
  getRoadWidth,
  MAIN_ROADS,
} from './road-geometry.js'

const INSTANCE_CELL_SIZE = 128
const INSTANCE_VISIBLE_RADIUS = 190

const BUILDING_COLORS = [
  0xcdbda8, 0xd8cdbc, 0xc6b49b, 0xd1c4b1,
  0xc7c8bd, 0xc8d0ca, 0xd4bda9, 0xbfb5a7,
]

function cleanPolyline(points) {
  const clean = []
  for (const point of points) {
    const previous = clean[clean.length - 1]
    if (!previous || Math.hypot(point.x - previous.x, point.z - previous.z) > 0.001) {
      clean.push(point)
    }
  }
  return clean
}

function makeSurfaceTexture(
  seed,
  base,
  amplitude,
  noiseSize = 32,
  grainAmplitude = 5,
) {
  const size = 256
  const noise = new Float32Array(noiseSize * noiseSize)
  const randomAt = (x, y) => {
    let value =
      Math.imul(x + seed, 374761393) +
      Math.imul(y + seed, 668265263)
    value = Math.imul(value ^ (value >>> 13), 1274126177)
    return ((value ^ (value >>> 16)) >>> 0) / 4294967295
  }

  for (let y = 0; y < noiseSize; y += 1) {
    for (let x = 0; x < noiseSize; x += 1) {
      noise[y * noiseSize + x] = randomAt(x, y)
    }
  }

  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    const gridY = y / (size / noiseSize)
    const y0 = Math.floor(gridY) % noiseSize
    const y1 = (y0 + 1) % noiseSize
    const ty = gridY - Math.floor(gridY)
    const smoothY = ty * ty * (3 - 2 * ty)

    for (let x = 0; x < size; x += 1) {
      const gridX = x / (size / noiseSize)
      const x0 = Math.floor(gridX) % noiseSize
      const x1 = (x0 + 1) % noiseSize
      const tx = gridX - Math.floor(gridX)
      const smoothX = tx * tx * (3 - 2 * tx)
      const top =
        noise[y0 * noiseSize + x0] * (1 - smoothX) +
        noise[y0 * noiseSize + x1] * smoothX
      const bottom =
        noise[y1 * noiseSize + x0] * (1 - smoothX) +
        noise[y1 * noiseSize + x1] * smoothX
      const coarse = top * (1 - smoothY) + bottom * smoothY
      const grain = (randomAt(x, y) - 0.5) * grainAmplitude
      const value = THREE.MathUtils.clamp(
        Math.round(base + (coarse - 0.5) * amplitude + grain),
        0,
        255,
      )
      const offset = (y * size + x) * 4
      pixels[offset] = value
      pixels[offset + 1] = value
      pixels[offset + 2] = value
      pixels[offset + 3] = 255
    }
  }

  const texture = new THREE.DataTexture(
    pixels,
    size,
    size,
    THREE.RGBAFormat,
  )
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.anisotropy = 8
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

function makeLinearSurfaceTexture(seed, base, amplitude, noiseSize, grain) {
  const texture = makeSurfaceTexture(
    seed,
    base,
    amplitude,
    noiseSize,
    grain,
  )
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  return texture
}

function hashString(value) {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function getBuildingHeight(tags, seed) {
  const explicitHeight = Number.parseFloat(tags.height)
  if (Number.isFinite(explicitHeight) && explicitHeight > 0) {
    return {
      height: Math.min(explicitHeight, 80),
      floors: Math.max(1, Math.min(24, Math.round(explicitHeight / 3.1))),
    }
  }

  const taggedLevels = Number.parseFloat(tags['building:levels'])
  if (Number.isFinite(taggedLevels) && taggedLevels > 0) {
    const floors = Math.max(1, Math.min(24, Math.round(taggedLevels)))
    return { height: floors * 3.15 + 0.35, floors }
  }

  const missingDataFloors = [1, 1, 2, 2, 2, 3, 3, 4, 5]
  const floors = missingDataFloors[seed % missingDataFloors.length]
  const roofVariation = [0.25, 0.55, 0.8][Math.floor(seed / 9) % 3]
  return { height: floors * 3.1 + roofVariation, floors }
}

function getInstanceCatalog() {
  const material = (color, roughness = 0.8, extra = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness, ...extra })
  const windowFrameParts = [
    { size: [1, 0.075, 1], position: [0, 0.462, 0] },
    { size: [1, 0.105, 1], position: [0, -0.447, 0.08] },
    { size: [0.075, 0.84, 1], position: [-0.462, 0, 0] },
    { size: [0.075, 0.84, 1], position: [0.462, 0, 0] },
    { size: [0.035, 0.82, 1], position: [0, 0, -0.02] },
    { size: [0.9, 0.035, 1], position: [0, 0.1, -0.02] },
  ]
  const windowFrameGeometries = windowFrameParts.map(({ size, position }) => {
    const geometry = new THREE.BoxGeometry(...size)
    geometry.translate(...position)
    return geometry
  })
  const windowFrameGeometry = mergeGeometries(windowFrameGeometries, false)
  for (const geometry of windowFrameGeometries) geometry.dispose()

  return {
    windowGlass: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        metalness: 0.24,
        roughness: 0.18,
        clearcoat: 0.9,
        clearcoatRoughness: 0.12,
      }),
      castShadow: false,
    },
    windowFrame: {
      geometry: windowFrameGeometry,
      material: material(0xd0c3b0, 0.82),
      castShadow: false,
    },
    roofEdge: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0xcfc7b8, 0.88),
      castShadow: false,
    },
    waterTank: {
      geometry: new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
      material: material(0x788589, 0.84),
      castShadow: true,
    },
    treeTrunk: {
      geometry: new THREE.CylinderGeometry(0.5, 0.42, 1, 8),
      material: material(0x71583e, 0.95),
      castShadow: true,
    },
    treeCanopy: {
      geometry: new THREE.SphereGeometry(1, 9, 7),
      material: material(0xffffff, 0.94),
      castShadow: true,
    },
    streetLampPost: {
      geometry: new THREE.CylinderGeometry(0.5, 0.58, 1, 8),
      material: material(0x454b4a, 0.72, { metalness: 0.25 }),
      castShadow: true,
    },
    streetLampArm: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0x454b4a, 0.72, { metalness: 0.25 }),
      castShadow: true,
    },
    streetLampHead: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0xffe4a6, 0.36, {
        emissive: 0x8e6022,
        emissiveIntensity: 0.22,
      }),
      castShadow: false,
    },
    powerPole: {
      geometry: new THREE.CylinderGeometry(0.5, 0.62, 1, 7),
      material: material(0x625a4c, 0.96),
      castShadow: true,
    },
    powerCrossbar: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0x554f43, 0.93),
      castShadow: true,
    },
    powerWire: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0x343a39, 0.66, { metalness: 0.25 }),
      castShadow: false,
    },
    streetSignPost: {
      geometry: new THREE.CylinderGeometry(0.5, 0.6, 1, 8),
      material: material(0x68706d, 0.7, { metalness: 0.2 }),
      castShadow: true,
    },
    streetSignboard: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0xffffff, 0.65),
      castShadow: true,
    },
    balconySlab: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0xaaa394, 0.92),
      castShadow: true,
    },
    balconyRail: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0x434a49, 0.68, { metalness: 0.3 }),
      castShadow: true,
    },
    balconyPost: {
      geometry: new THREE.CylinderGeometry(0.5, 0.5, 1, 6),
      material: material(0x4c5351, 0.66, { metalness: 0.28 }),
      castShadow: true,
    },
    shopGlazing: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        metalness: 0.2,
        roughness: 0.16,
        clearcoat: 1,
      }),
      castShadow: false,
    },
    shopAwning: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0xffffff, 0.7),
      castShadow: true,
    },
    shopSignboard: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0xffffff, 0.62),
      castShadow: true,
    },
    drainGrate: {
      geometry: new THREE.BoxGeometry(1, 1, 1),
      material: material(0x515958, 0.7, { metalness: 0.48 }),
      castShadow: false,
    },
  }
}

function createInstanceChunkBuilder(scene) {
  const catalog = getInstanceCatalog()
  const chunks = new Map()
  const colors = new Map()
  const transform = new THREE.Object3D()

  function getColor(value) {
    if (!colors.has(value)) colors.set(value, new THREE.Color(value))
    return colors.get(value)
  }

  function add(type, position, rotation, scale, color) {
    const cellX = Math.floor(position.x / INSTANCE_CELL_SIZE)
    const cellZ = Math.floor(position.z / INSTANCE_CELL_SIZE)
    const key = `${cellX},${cellZ}`
    let chunk = chunks.get(key)
    if (!chunk) {
      chunk = { cellX, cellZ, instances: new Map(), meshes: [] }
      chunks.set(key, chunk)
    }

    const instances = chunk.instances.get(type) ?? []
    instances.push({ position, rotation, scale, color })
    chunk.instances.set(type, instances)
  }

  function finish() {
    for (const chunk of chunks.values()) {
      for (const [type, instances] of chunk.instances) {
        const definition = catalog[type]
        const mesh = new THREE.InstancedMesh(
          definition.geometry,
          definition.material,
          instances.length,
        )
        mesh.name = type
        mesh.castShadow = definition.castShadow
        mesh.receiveShadow = false

        for (let index = 0; index < instances.length; index += 1) {
          const instance = instances[index]
          transform.position.set(
            instance.position.x,
            instance.position.y,
            instance.position.z,
          )
          transform.rotation.set(0, instance.rotation, 0)
          transform.scale.set(
            instance.scale[0],
            instance.scale[1],
            instance.scale[2],
          )
          transform.updateMatrix()
          mesh.setMatrixAt(index, transform.matrix)
          if (instance.color !== undefined) {
            mesh.setColorAt(index, getColor(instance.color))
          }
        }

        mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage)
        mesh.instanceMatrix.needsUpdate = true
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
        mesh.computeBoundingSphere()
        mesh.visible = false
        scene.add(mesh)
        chunk.meshes.push(mesh)
      }
    }

    let previousCell = ''
    return function updateNear(position, force = false) {
      const cellX = Math.floor(position.x / INSTANCE_CELL_SIZE)
      const cellZ = Math.floor(position.z / INSTANCE_CELL_SIZE)
      const currentCell = `${cellX},${cellZ}`
      if (!force && currentCell === previousCell) return
      previousCell = currentCell

      const radiusSquared = INSTANCE_VISIBLE_RADIUS ** 2
      for (const chunk of chunks.values()) {
        const left = chunk.cellX * INSTANCE_CELL_SIZE
        const right = left + INSTANCE_CELL_SIZE
        const top = chunk.cellZ * INSTANCE_CELL_SIZE
        const bottom = top + INSTANCE_CELL_SIZE
        const dx = Math.max(left - position.x, 0, position.x - right)
        const dz = Math.max(top - position.z, 0, position.z - bottom)
        const visible = dx * dx + dz * dz <= radiusSquared
        for (const mesh of chunk.meshes) mesh.visible = visible
      }
    }
  }

  return { add, finish }
}

function getPolygonArea(ring) {
  let area = 0
  for (let index = 0; index < ring.length; index += 1) {
    const current = ring[index]
    const next = ring[(index + 1) % ring.length]
    area += current.x * next.z - next.x * current.z
  }
  return area / 2
}

function addNamedSign(scene, text, position, rotation, width, color) {
  if (typeof document === 'undefined' || !text) return
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 128
  const context = canvas.getContext('2d')
  if (!context) return

  context.fillStyle = `#${color.toString(16).padStart(6, '0')}`
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.strokeStyle = '#d7c89e'
  context.lineWidth = 8
  context.strokeRect(7, 7, canvas.width - 14, canvas.height - 14)
  context.fillStyle = '#f2eee3'
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  let fontSize = 42
  context.font = `600 ${fontSize}px "Noto Sans Bengali", "Segoe UI", sans-serif`
  while (context.measureText(text).width > canvas.width - 56 && fontSize > 20) {
    fontSize -= 2
    context.font = `600 ${fontSize}px "Noto Sans Bengali", "Segoe UI", sans-serif`
  }
  context.fillText(text, canvas.width / 2, canvas.height / 2)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(width - 0.12, 0.48),
    new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.72,
      side: THREE.DoubleSide,
    }),
  )
  sign.position.set(position.x, position.y, position.z)
  sign.rotation.y = rotation
  scene.add(sign)
}

function addBuildingDetails(scene, instances, ring, height, floors, seed, tags) {
  const area = Math.abs(getPolygonArea(ring))
  const winding = getPolygonArea(ring) >= 0 ? 1 : -1
  const floorHeight = height / floors
  const windowColors = [0x29414a, 0x354e55, 0x456069]
  const windowColor = windowColors[seed % windowColors.length]
  let frontEdge = null

  for (let index = 0; index < ring.length; index += 1) {
    const start = ring[index]
    const end = ring[(index + 1) % ring.length]
    const dx = end.x - start.x
    const dz = end.z - start.z
    const length = Math.hypot(dx, dz)
    if (length < 0.1) continue

    const rotation = Math.atan2(-dz, dx)
    const outward = {
      x: (winding * dz) / length,
      z: (-winding * dx) / length,
    }
    if (!frontEdge || length > frontEdge.length) {
      frontEdge = { start, end, length, rotation, outward }
    }

    instances.add(
      'roofEdge',
      { x: (start.x + end.x) / 2, y: height + 0.07, z: (start.z + end.z) / 2 },
      rotation,
      [length + 0.04, 0.12, 0.14],
    )

    const windowCount = Math.floor(length / 2.8)
    if (windowCount > 0) {
      for (let windowIndex = 0; windowIndex < windowCount; windowIndex += 1) {
        const along = (windowIndex + 1) / (windowCount + 1)
        const x = start.x + dx * along + outward.x * 0.045
        const z = start.z + dz * along + outward.z * 0.045

        for (let floor = 0; floor < floors; floor += 1) {
          const windowHeight = Math.min(0.92, floorHeight * 0.43)
          const windowWidth = Math.min(
            1.05,
            (length / (windowCount + 1)) * 0.48,
          )
          const windowPosition = {
            x,
            y: 0.04 + floor * floorHeight + floorHeight * 0.55,
            z,
          }
          instances.add(
            'windowFrame',
            windowPosition,
            rotation,
            [windowWidth, windowHeight, 0.12],
          )
          instances.add(
            'windowGlass',
            windowPosition,
            rotation,
            [windowWidth - 0.14, windowHeight - 0.13, 0.045],
            windowColor,
          )
        }
      }
    }
  }

  if (frontEdge && area > 28 && floors >= 2 && seed % 2 === 0) {
    const balconyWidth = Math.min(1.8, frontEdge.length * 0.42)
    if (balconyWidth > 1.15) {
      const along = 0.5
      const x =
        (frontEdge.start.x + frontEdge.end.x) / 2 +
        (frontEdge.end.x - frontEdge.start.x) * (along - 0.5) +
        frontEdge.outward.x * 0.48
      const z =
        (frontEdge.start.z + frontEdge.end.z) / 2 +
        (frontEdge.end.z - frontEdge.start.z) * (along - 0.5) +
        frontEdge.outward.z * 0.48

      for (let floor = 1; floor < Math.min(floors, 5); floor += 1) {
        const slabY = 0.025 + floor * floorHeight + 0.04
        instances.add(
          'balconySlab',
          { x, y: slabY, z },
          frontEdge.rotation,
          [balconyWidth, 0.12, 0.82],
        )
        instances.add(
          'balconyRail',
          {
            x: x + frontEdge.outward.x * 0.79,
            y: slabY + 0.52,
            z: z + frontEdge.outward.z * 0.79,
          },
          frontEdge.rotation,
          [balconyWidth, 0.045, 0.045],
        )

        for (const side of [-1, 1]) {
          const sideX =
            x +
            frontEdge.outward.x * 0.4 +
            Math.cos(frontEdge.rotation) * side * balconyWidth / 2
          const sideZ =
            z +
            frontEdge.outward.z * 0.4 -
            Math.sin(frontEdge.rotation) * side * balconyWidth / 2
          instances.add(
            'balconyRail',
            { x: sideX, y: slabY + 0.52, z: sideZ },
            frontEdge.rotation,
            [0.045, 0.045, 0.8],
          )
          instances.add(
            'balconyPost',
            { x: sideX, y: slabY + 0.27, z: sideZ },
            0,
            [0.045, 0.54, 0.045],
          )
        }
      }
    }
  }

  const isShop =
    Boolean(tags.shop) ||
    tags.building === 'retail' ||
    tags.building === 'commercial' ||
    tags.amenity === 'marketplace'
  if (frontEdge && isShop && frontEdge.length > 3.2) {
    const width = Math.min(4, frontEdge.length - 0.5)
    const center = {
      x: (frontEdge.start.x + frontEdge.end.x) / 2,
      z: (frontEdge.start.z + frontEdge.end.z) / 2,
    }
    const signColor = [0x294c47, 0x3c4656, 0x74483d][seed % 3]
    instances.add(
      'shopGlazing',
      {
        x: center.x + frontEdge.outward.x * 0.055,
        y: 1.05,
        z: center.z + frontEdge.outward.z * 0.055,
      },
      frontEdge.rotation,
      [width, 1.55, 0.07],
    )
    instances.add(
      'shopAwning',
      {
        x: center.x + frontEdge.outward.x * 0.48,
        y: 2.15,
        z: center.z + frontEdge.outward.z * 0.48,
      },
      frontEdge.rotation,
      [width + 0.2, 0.11, 0.85],
      [0x8e5142, 0x486454, 0xb19a63][seed % 3],
    )
    instances.add(
      'shopSignboard',
      {
        x: center.x + frontEdge.outward.x * 0.09,
        y: 2.85,
        z: center.z + frontEdge.outward.z * 0.09,
      },
      frontEdge.rotation,
      [width, 0.62, 0.13],
      signColor,
    )
    addNamedSign(
      scene,
      tags['name:en'] || tags.name || tags['name:bn'],
      {
        x: center.x + frontEdge.outward.x * 0.17,
        y: 2.85,
        z: center.z + frontEdge.outward.z * 0.17,
      },
      frontEdge.rotation,
      width,
      signColor,
    )
  }

  if (area > 9 && seed % 7 === 0) {
    const center = ring.reduce(
      (sum, point) => ({ x: sum.x + point.x, z: sum.z + point.z }),
      { x: 0, z: 0 },
    )
    center.x /= ring.length
    center.z /= ring.length
    instances.add(
      'waterTank',
      { x: center.x, y: height + 0.62, z: center.z },
      0,
      [0.78, 1.24, 0.78],
      0x788589,
    )
  }
}

function getBuildingFootprints(elements, toWorldPosition) {
  const footprints = []
  for (const way of elements) {
    if (!way.tags?.building || way.tags.building === 'no') continue
    if (!Array.isArray(way.geometry) || way.geometry.length < 4) continue

    const ring = cleanPolyline(way.geometry.map(toWorldPosition))
    if (ring.length > 2) {
      const first = ring[0]
      const last = ring[ring.length - 1]
      if (first.x === last.x && first.z === last.z) ring.pop()
    }
    if (ring.length < 3) continue
    footprints.push({ id: String(way.id ?? footprints.length), way, ring })
  }
  return footprints
}

function addBuildings(
  scene,
  footprints,
  instances,
  plasterTexture,
  roadAreaIndex,
) {
  const geometriesByCell = new Map()
  const buildingMeshes = []
  const collisionPolygons = []
  const buildingColliders = []
  let skippedBuildings = 0

  for (const { way, ring } of footprints) {
    if (roadAreaIndex.intersectsPolygon(ring)) {
      skippedBuildings += 1
      continue
    }
    collisionPolygons.push(ring)

    const seed = hashString(String(way.id ?? `${ring[0].x}:${ring[0].z}`))
    const { height, floors } = getBuildingHeight(way.tags, seed)
    const colorIndex = seed % BUILDING_COLORS.length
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
    geometry.translate(0, 0.025, 0)

    const color = new THREE.Color(BUILDING_COLORS[colorIndex])
    const vertexColors = new Float32Array(
      geometry.getAttribute('position').count * 3,
    )
    for (let index = 0; index < vertexColors.length; index += 3) {
      vertexColors[index] = color.r
      vertexColors[index + 1] = color.g
      vertexColors[index + 2] = color.b
    }
    geometry.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(vertexColors, 3),
    )

    const center = ring.reduce(
      (sum, point) => ({ x: sum.x + point.x, z: sum.z + point.z }),
      { x: 0, z: 0 },
    )
    center.x /= ring.length
    center.z /= ring.length
    const cellKey = `${Math.floor(center.x / INSTANCE_CELL_SIZE)},${Math.floor(center.z / INSTANCE_CELL_SIZE)}`
    const geometries = geometriesByCell.get(cellKey) ?? []
    geometries.push(geometry)
    geometriesByCell.set(cellKey, geometries)

    addBuildingDetails(scene, instances, ring, height, floors, seed, way.tags)
  }

  for (const [cellKey, geometries] of geometriesByCell) {
    const mergedGeometry = mergeGeometries(geometries, false)
    if (!mergedGeometry) throw new Error('Unable to merge building geometries')
    const vertexCount = mergedGeometry.getAttribute('position').count
    buildingColliders.push({
      vertices: Float32Array.from(
        mergedGeometry.getAttribute('position').array,
      ),
      indices: mergedGeometry.index
        ? Uint32Array.from(mergedGeometry.index.array)
        : Uint32Array.from({ length: vertexCount }, (_, index) => index),
    })
    for (const geometry of geometries) geometry.dispose()

    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: plasterTexture,
      bumpMap: plasterTexture,
      bumpScale: 0.018,
      roughness: 0.88,
      vertexColors: true,
    })
    const buildings = new THREE.Mesh(mergedGeometry, material)
    buildings.castShadow = true
    buildings.receiveShadow = true
    buildings.visible = false
    scene.add(buildings)
    const [cellX, cellZ] = cellKey.split(',').map(Number)
    buildingMeshes.push({ cellX, cellZ, mesh: buildings })
  }

  return {
    collisionIndex: createBuildingCollisionIndex(collisionPolygons),
    buildingColliders,
    buildingMeshes,
    skippedBuildings,
  }
}

function samplePolyline(points, spacing) {
  const samples = []
  let nextDistance = spacing / 2
  let traveled = 0

  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]
    const end = points[index]
    const dx = end.x - start.x
    const dz = end.z - start.z
    const length = Math.hypot(dx, dz)
    if (length === 0) continue

    while (nextDistance <= traveled + length) {
      const ratio = (nextDistance - traveled) / length
      samples.push({
        x: start.x + dx * ratio,
        z: start.z + dz * ratio,
        directionX: dx / length,
        directionZ: dz / length,
      })
      nextDistance += spacing
    }

    traveled += length
  }

  return samples
}

function addRoadsideProps(
  scene,
  elements,
  toWorldPosition,
  buildingCollisionIndex,
  roadAreaIndex,
  instances,
) {
  const placements = new Map()
  const collisionProps = []

  function isClear(position, heading, roadClearance = 1.25) {
    if (roadAreaIndex.blocksPoint(position, roadClearance)) return false

    const cellX = Math.floor(position.x / 4)
    const cellZ = Math.floor(position.z / 4)
    for (let x = cellX - 1; x <= cellX + 1; x += 1) {
      for (let z = cellZ - 1; z <= cellZ + 1; z += 1) {
        const nearby = placements.get(`${x},${z}`) ?? []
        if (
          nearby.some(
            (point) =>
              Math.hypot(point.x - position.x, point.z - position.z) < 3.2,
          )
        ) {
          return false
        }
      }
    }

    if (buildingCollisionIndex.blocks(position, heading + Math.PI / 2)) {
      return false
    }

    const key = `${cellX},${cellZ}`
    const nearby = placements.get(key) ?? []
    nearby.push(position)
    placements.set(key, nearby)
    return true
  }

  for (const way of elements) {
    if (!way.tags?.highway || !Array.isArray(way.geometry)) continue
    const type = way.tags.highway
    if (type === 'steps' || type === 'path' || type === 'track') continue
    const points = cleanPolyline(way.geometry.map(toWorldPosition))
    if (points.length < 2) continue

    const { width } = getRoadWidth(way.tags, way.id)
    const mainRoad = MAIN_ROADS.has(type)
    const spacing = mainRoad ? 42 : 58
    const samples = samplePolyline(points, spacing)
    const poleSide = Number(way.id ?? 0) % 2 === 0 ? -1 : 1
    let previousPole = null

    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index]
      const normalX = -sample.directionZ
      const normalZ = sample.directionX
      const roadHeading = Math.atan2(-sample.directionZ, sample.directionX)

      for (const side of [-1, 1]) {
        const offset = mainRoad
          ? width / 2 + 3.1
          : width / 2 + 2.5
        const position = {
          x: sample.x + normalX * side * offset,
          y: 0,
          z: sample.z + normalZ * side * offset,
        }

        if (mainRoad) {
          if (index % 2 === 0) {
            const gratePosition = {
              x: sample.x + normalX * side * (width / 2 + 0.2),
              y: 0.29,
              z: sample.z + normalZ * side * (width / 2 + 0.2),
            }
            instances.add(
              'drainGrate',
              gratePosition,
              roadHeading,
              [0.72, 0.025, 0.28],
            )
          }

          if (isClear(position, roadHeading)) {
            const variation =
              ((index + Math.round(position.x)) % 3 + 3) % 3
            collisionProps.push({
              x: position.x,
              y: 1.65,
              z: position.z,
              halfWidth: 0.22,
              halfHeight: 1.65,
              kind: 'pole',
            })
            instances.add(
              'treeTrunk',
              { x: position.x, y: 1.65, z: position.z },
              0,
              [0.2, 3.3 + variation * 0.2, 0.2],
            )
            instances.add(
              'treeCanopy',
              { x: position.x, y: 3.5 + variation * 0.2, z: position.z },
              0,
              [1.15 + variation * 0.08, 1.45, 1.15 + variation * 0.08],
              [0x527653, 0x648256, 0x718957][variation],
            )
          }

          if (index % 2 === 0) {
            const lampPosition = {
              x: sample.x + normalX * side * (width / 2 + 7),
              y: 0,
              z: sample.z + normalZ * side * (width / 2 + 7),
            }
            if (isClear(lampPosition, roadHeading)) {
              collisionProps.push({
                x: lampPosition.x,
                y: 3.05,
                z: lampPosition.z,
                halfWidth: 0.1,
                halfHeight: 3.05,
                kind: 'pole',
              })
              const towardRoadX = -normalX * side
              const towardRoadZ = -normalZ * side
              const armRotation = Math.atan2(-towardRoadZ, towardRoadX)
              instances.add(
                'streetLampPost',
                { x: lampPosition.x, y: 3.05, z: lampPosition.z },
                0,
                [0.14, 6.1, 0.14],
              )
              instances.add(
                'streetLampArm',
                {
                  x: lampPosition.x + towardRoadX * 0.52,
                  y: 5.75,
                  z: lampPosition.z + towardRoadZ * 0.52,
                },
                armRotation,
                [1.05, 0.075, 0.075],
              )
              instances.add(
                'streetLampHead',
                {
                  x: lampPosition.x + towardRoadX * 1.02,
                  y: 5.65,
                  z: lampPosition.z + towardRoadZ * 1.02,
                },
                armRotation,
                [0.42, 0.13, 0.28],
              )
            }
          }
        } else {
          const treeSide = index % 2 === 0 ? -1 : 1
          if (
            type === 'tertiary' &&
            index % 3 === 0 &&
            side === treeSide &&
            isClear(position, roadHeading)
          ) {
            const variation = index % 2
            collisionProps.push({
              x: position.x,
              y: 1.55,
              z: position.z,
              halfWidth: 0.21,
              halfHeight: 1.55,
              kind: 'pole',
            })
            instances.add(
              'treeTrunk',
              { x: position.x, y: 1.55, z: position.z },
              0,
              [0.19, 3.1, 0.19],
            )
            instances.add(
              'treeCanopy',
              { x: position.x, y: 3.3, z: position.z },
              0,
              [1.05, 1.3, 1.05],
              variation === 0 ? 0x5d7d51 : 0x718956,
            )
          }

          if (index % 3 === 1 && side === poleSide) {
            if (!isClear(position, roadHeading)) {
              previousPole = null
              continue
            }

            if (previousPole) {
              const dx = position.x - previousPole.x
              const dz = position.z - previousPole.z
              const length = Math.hypot(dx, dz)
              const cableRotation = Math.atan2(-dz, dx)
              const cableNormalX = -dz / length
              const cableNormalZ = dx / length
              for (const cableOffset of [-0.48, 0, 0.48]) {
                instances.add(
                  'powerWire',
                  {
                    x:
                      (position.x + previousPole.x) / 2 +
                      cableNormalX * cableOffset,
                    y: 6.72 - Math.min(length * 0.0015, 0.22),
                    z:
                      (position.z + previousPole.z) / 2 +
                      cableNormalZ * cableOffset,
                  },
                  cableRotation,
                  [length, 0.014, 0.014],
                )
              }
            }

            collisionProps.push({
              x: position.x,
              y: 3.65,
              z: position.z,
              halfWidth: 0.12,
              halfHeight: 3.65,
              kind: 'pole',
            })
            instances.add(
              'powerPole',
              { x: position.x, y: 3.65, z: position.z },
              0,
              [0.22, 7.3, 0.22],
            )
            instances.add(
              'powerCrossbar',
              { x: position.x, y: 6.75, z: position.z },
              roadHeading + Math.PI / 2,
              [1.7, 0.14, 0.14],
            )
            previousPole = position
          }
        }
      }
    }

    const roadName = way.tags['name:en'] || way.tags.name || way.tags['name:bn']
    if (mainRoad && roadName && samples.length > 2) {
      const sample = samples[Math.floor(samples.length / 2)]
      const normalX = -sample.directionZ
      const normalZ = sample.directionX
      const signSide = Number(way.id ?? 0) % 2 === 0 ? -1 : 1
      const roadHeading = Math.atan2(-sample.directionZ, sample.directionX)
      const position = {
        x: sample.x + normalX * signSide * (width / 2 + 5),
        y: 0,
        z: sample.z + normalZ * signSide * (width / 2 + 5),
      }

      if (isClear(position, roadHeading)) {
        const signColor = 0x285344
        collisionProps.push(
          {
            x: position.x - 0.52,
            y: 1.4,
            z: position.z,
            halfWidth: 0.07,
            halfHeight: 1.4,
            kind: 'pole',
          },
          {
            x: position.x + 0.52,
            y: 1.4,
            z: position.z,
            halfWidth: 0.07,
            halfHeight: 1.4,
            kind: 'pole',
          },
        )
        instances.add(
          'streetSignPost',
          { x: position.x - 0.52, y: 1.4, z: position.z },
          0,
          [0.09, 2.8, 0.09],
        )
        instances.add(
          'streetSignPost',
          { x: position.x + 0.52, y: 1.4, z: position.z },
          0,
          [0.09, 2.8, 0.09],
        )
        instances.add(
          'streetSignboard',
          { x: position.x, y: 2.75, z: position.z },
          roadHeading,
          [3.8, 0.72, 0.12],
          signColor,
        )
        addNamedSign(
          scene,
          roadName,
          { x: position.x, y: 2.75, z: position.z + 0.08 },
          roadHeading,
          3.8,
          signColor,
        )
      }
    }
  }
  return collisionProps
}

export function createScenery(scene, elements, toWorldPosition, groundBounds) {
  const instances = createInstanceChunkBuilder(scene)
  const textures = {
    asphaltColor: makeSurfaceTexture(1147, 238, 8, 64, 4),
    asphaltBump: makeLinearSurfaceTexture(4113, 128, 8, 64, 4),
    asphaltRoughness: makeLinearSurfaceTexture(5523, 236, 16, 32, 6),
    concreteColor: makeSurfaceTexture(7727, 237, 9, 48, 4),
    concreteBump: makeLinearSurfaceTexture(9743, 128, 12, 48, 4),
    concreteRoughness: makeLinearSurfaceTexture(1051, 239, 11, 32, 4),
    earthColor: makeSurfaceTexture(3379, 224, 18, 32, 8),
    earthBump: makeLinearSurfaceTexture(6397, 128, 18, 48, 6),
    earthRoughness: makeLinearSurfaceTexture(8123, 232, 18, 32, 7),
  }
  const plasterTexture = makeSurfaceTexture(8893, 235, 12)
  const buildingFootprints = getBuildingFootprints(elements, toWorldPosition)
  const roadData = buildRoadGeometry(
    elements,
    toWorldPosition,
    undefined,
    buildingFootprints.map(({ ring }) => ring),
  )
  const buildings = addBuildings(
    scene,
    buildingFootprints,
    instances,
    plasterTexture,
    roadData.roadAreaIndex,
  )
  const roadScene = addRoads(
    scene,
    roadData,
    textures,
    groundBounds,
  )
  const buildingOverlapsRemaining = Math.max(
    0,
    roadData.conflictReport.finalBuildingOverlaps -
      buildings.skippedBuildings,
  )
  console.info(
    `[road-clearance] initial building overlaps: ${roadData.conflictReport.initialBuildingOverlaps}; ` +
      `narrowed roads: ${roadData.conflictReport.narrowedRoads} ` +
      `(${roadData.conflictReport.narrowedRoadSegments} segments); ` +
      `skipped buildings: ${buildings.skippedBuildings}; ` +
      `remaining overlaps: ${buildingOverlapsRemaining}`,
  )
  const roadsideColliders = addRoadsideProps(
    scene,
    elements,
    toWorldPosition,
    buildings.collisionIndex,
    roadData.roadAreaIndex,
    instances,
  )
  const updateInstancesNear = instances.finish()
  let previousBuildingCell = ''
  function updateNear(position, force = false) {
    updateInstancesNear(position, force)
    const cellX = Math.floor(position.x / INSTANCE_CELL_SIZE)
    const cellZ = Math.floor(position.z / INSTANCE_CELL_SIZE)
    const currentCell = `${cellX},${cellZ}`
    if (!force && currentCell === previousBuildingCell) return
    previousBuildingCell = currentCell

    const radiusSquared = INSTANCE_VISIBLE_RADIUS ** 2
    for (const { cellX: buildingCellX, cellZ: buildingCellZ, mesh } of buildings.buildingMeshes) {
      const left = buildingCellX * INSTANCE_CELL_SIZE
      const right = left + INSTANCE_CELL_SIZE
      const top = buildingCellZ * INSTANCE_CELL_SIZE
      const bottom = top + INSTANCE_CELL_SIZE
      const dx = Math.max(left - position.x, 0, position.x - right)
      const dz = Math.max(top - position.z, 0, position.z - bottom)
      mesh.visible = dx * dx + dz * dz <= radiusSquared
    }
  }

  return {
    buildingCollisionIndex: buildings.collisionIndex,
    buildingColliders: buildings.buildingColliders,
    roadsideColliders,
    roadSurfaceIndex: roadData.roadAreaIndex.roadSurfaceIndex,
    roads: roadData.roads,
    crossings: roadData.crossings,
    walkwayPaths: roadData.walkwayPaths,
    updateNear,
    setRoadDebugVisible: roadScene.setDebugVisible,
  }
}
