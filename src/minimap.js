const NEARBY_WIDTH_METERS = 900
const REDRAW_INTERVAL = 1000 / 15
const LABEL_FONT = '8px system-ui, sans-serif'
const WATERWAY_TYPES = new Set([
  'canal',
  'ditch',
  'drain',
  'river',
  'stream',
])

function isWaterPolygon(tags = {}) {
  return Boolean(
    tags.natural === 'water' ||
      tags.water ||
      tags.landuse === 'reservoir' ||
      tags.waterway === 'riverbank',
  )
}

function isWaterway(tags = {}) {
  return WATERWAY_TYPES.has(tags.waterway)
}

function getPolylineMidpoint(points) {
  let totalLength = 0
  for (let index = 0; index < points.length - 1; index += 1) {
    totalLength += Math.hypot(
      points[index + 1].x - points[index].x,
      points[index + 1].z - points[index].z,
    )
  }
  if (totalLength === 0) return points[0]

  let traveled = 0
  const midpoint = totalLength / 2
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index]
    const end = points[index + 1]
    const length = Math.hypot(end.x - start.x, end.z - start.z)
    if (traveled + length >= midpoint) {
      const ratio = (midpoint - traveled) / length
      return {
        x: start.x + (end.x - start.x) * ratio,
        z: start.z + (end.z - start.z) * ratio,
      }
    }
    traveled += length
  }
  return points[points.length - 1]
}

function getFeatureAnchor(points, tags) {
  if (tags.highway) return getPolylineMidpoint(points)

  if (points.length >= 4) {
    const first = points[0]
    const last = points[points.length - 1]
    if (first.x === last.x && first.z === last.z) {
      let area = 0
      let centerX = 0
      let centerZ = 0
      for (let index = 0; index < points.length - 1; index += 1) {
        const current = points[index]
        const next = points[index + 1]
        const cross = current.x * next.z - next.x * current.z
        area += cross
        centerX += (current.x + next.x) * cross
        centerZ += (current.z + next.z) * cross
      }
      if (Math.abs(area) > 1e-8) {
        return {
          x: centerX / (3 * area),
          z: centerZ / (3 * area),
        }
      }
    }
  }

  return points.reduce(
    (center, point) => ({
      x: center.x + point.x / points.length,
      z: center.z + point.z / points.length,
    }),
    { x: 0, z: 0 },
  )
}

function getLabelPriority(tags) {
  if (
    tags.amenity ||
    tags.shop ||
    tags.tourism ||
    tags.natural ||
    tags.waterway ||
    tags.place
  ) {
    return 0
  }
  if (tags.highway) return 1
  if (tags.building) return 2
  return 3
}

function getLabelSpanThreshold(tags) {
  if (
    tags.amenity ||
    tags.shop ||
    tags.tourism ||
    tags.natural ||
    tags.waterway ||
    tags.place
  ) {
    return 18000
  }
  if (tags.highway) return 6500
  if (tags.building) return 1800
  return 3000
}

function wrapLabel(context, name, maximumWidth) {
  const lines = []
  let line = ''
  for (const word of name.split(/\s+/)) {
    if (context.measureText(word).width > maximumWidth) {
      if (line) {
        lines.push(line)
        line = ''
      }
      let fragment = ''
      for (const character of word) {
        const next = fragment + character
        if (fragment && context.measureText(next).width > maximumWidth) {
          lines.push(fragment)
          fragment = character
        } else {
          fragment = next
        }
      }
      line = fragment
      continue
    }

    const next = line ? `${line} ${word}` : word
    if (line && context.measureText(next).width > maximumWidth) {
      lines.push(line)
      line = word
    } else {
      line = next
    }
  }
  if (line) lines.push(line)
  return lines
}

function getPaths(elements, toWorldPosition) {
  const roads = []
  const water = []
  const locations = []

  for (const element of elements) {
    if (element.type === 'way' && Array.isArray(element.geometry)) {
      const points = element.geometry.map(toWorldPosition)
      const name = element.tags?.name?.trim()
      if (name && points.length > 1) {
        locations.push({
          name,
          point: getFeatureAnchor(points, element.tags),
          priority: getLabelPriority(element.tags),
          minSpan: getLabelSpanThreshold(element.tags),
        })
      }
      if (element.tags?.highway && points.length > 1) {
        roads.push({ points, type: element.tags.highway })
      }
      if (
        (isWaterway(element.tags) || isWaterPolygon(element.tags)) &&
        points.length > 1
      ) {
        water.push({
          points,
          closed: isWaterPolygon(element.tags),
        })
      }
    }

    if (
      element.type !== 'relation' ||
      element.tags?.type !== 'multipolygon' ||
      !isWaterPolygon(element.tags)
    ) {
      continue
    }
    for (const member of element.members ?? []) {
      if (member.role !== 'outer' || !Array.isArray(member.geometry)) continue
      const points = member.geometry.map(toWorldPosition)
      if (points.length > 2) water.push({ points, closed: true })
    }
  }

  return { roads, water, locations }
}

function roadStyle(type) {
  if (['motorway', 'trunk', 'primary', 'primary_link'].includes(type)) {
    return { color: '#e6bf78', width: 2.6 }
  }
  if (['secondary', 'secondary_link'].includes(type)) {
    return { color: '#ded0ae', width: 1.8 }
  }
  if (['tertiary', 'tertiary_link'].includes(type)) {
    return { color: '#c9c6b8', width: 1.25 }
  }
  return { color: '#858a82', width: 0.75 }
}

export function createMinimap(canvas, modeLabel, elements, mapBounds, toWorldPosition) {
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Unable to create the minimap canvas context')

  const { roads, water, locations } = getPaths(elements, toWorldPosition)
  let wholeMap = false
  let nearbyZoom = 1
  let wholeMapZoom = 1
  let panX = 0
  let panZ = 0
  let dragPointerId = null
  let lastPointerX = 0
  let lastPointerY = 0
  let lastDraw = -Infinity
  let lastState = null

  function getZoom() {
    return wholeMap ? wholeMapZoom : nearbyZoom
  }

  function updateModeLabel() {
    modeLabel.textContent =
      `${wholeMap ? 'WHOLE MAP' : 'NEARBY'} · M · ${getZoom().toFixed(1)}×`
  }

  function draw(position, heading, force = false) {
    const now = performance.now()
    if (!force && now - lastDraw < REDRAW_INTERVAL) return
    lastDraw = now

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    const pixelWidth = Math.round(width * dpr)
    const pixelHeight = Math.round(height * dpr)
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth
      canvas.height = pixelHeight
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    context.clearRect(0, 0, width, height)
    context.fillStyle = '#202824'
    context.fillRect(0, 0, width, height)

    const padding = 8
    let centerX = position.x
    let centerZ = position.z
    let scale = (width - padding * 2) / NEARBY_WIDTH_METERS
    if (wholeMap) {
      centerX = (mapBounds.minX + mapBounds.maxX) / 2 + panX
      centerZ = (mapBounds.minZ + mapBounds.maxZ) / 2 + panZ
      const boundsWidth = Math.max(mapBounds.maxX - mapBounds.minX, 1)
      const boundsHeight = Math.max(mapBounds.maxZ - mapBounds.minZ, 1)
      scale = Math.min(
        (width - padding * 2) / boundsWidth,
        (height - padding * 2) / boundsHeight,
      )
    }
    scale *= getZoom()

    const toCanvas = (point) => ({
      x: width / 2 + (point.x - centerX) * scale,
      y: height / 2 + (point.z - centerZ) * scale,
    })

    context.save()
    context.beginPath()
    context.rect(0, 0, width, height)
    context.clip()

    for (const path of water) {
      context.beginPath()
      path.points.forEach((point, index) => {
        const pixel = toCanvas(point)
        if (index === 0) context.moveTo(pixel.x, pixel.y)
        else context.lineTo(pixel.x, pixel.y)
      })
      if (path.closed) {
        context.closePath()
        context.fillStyle = '#397e9a'
        context.fill()
        context.strokeStyle = '#6aaec6'
        context.lineWidth = 0.8
        context.stroke()
      } else {
        context.strokeStyle = '#4d9db9'
        context.lineWidth = 2.2
        context.lineCap = 'round'
        context.lineJoin = 'round'
        context.stroke()
      }
    }

    for (const road of roads) {
      const style = roadStyle(road.type)
      context.beginPath()
      road.points.forEach((point, index) => {
        const pixel = toCanvas(point)
        if (index === 0) context.moveTo(pixel.x, pixel.y)
        else context.lineTo(pixel.x, pixel.y)
      })
      context.strokeStyle = style.color
      context.lineWidth = style.width
      context.lineCap = 'round'
      context.lineJoin = 'round'
      context.stroke()
    }

    const trafficColors = {
      autoRickshaw: '#e5c34c',
      rickshaw: '#7cce9d',
      motorcycle: '#82c7df',
      car: '#d49b7a',
      bus: '#91a4e0',
    }
    for (const marker of lastState?.traffic ?? []) {
      const pixel = toCanvas(marker)
      if (
        pixel.x < -4 ||
        pixel.x > width + 4 ||
        pixel.y < -4 ||
        pixel.y > height + 4
      ) {
        continue
      }
      context.beginPath()
      context.arc(pixel.x, pixel.y, 3, 0, Math.PI * 2)
      context.fillStyle = '#17221e'
      context.fill()
      context.beginPath()
      context.arc(pixel.x, pixel.y, 2, 0, Math.PI * 2)
      context.fillStyle = trafficColors[marker.type] ?? '#e5e8dc'
      context.fill()
    }

    const car = toCanvas(position)
    const visibleSpan = width / scale
    const visibleLocations = locations
      .filter((location) => visibleSpan <= location.minSpan)
      .map((location) => ({
        ...location,
        pixel: toCanvas(location.point),
        distance: Math.hypot(
          location.point.x - centerX,
          location.point.z - centerZ,
        ),
      }))
      .filter(
        ({ pixel }) =>
          pixel.x >= -8 &&
          pixel.x <= width + 8 &&
          pixel.y >= -8 &&
          pixel.y <= height + 8,
      )
      .sort((first, second) => {
        if (first.priority !== second.priority) {
          return first.priority - second.priority
        }
        return first.distance - second.distance
      })

    context.font = LABEL_FONT
    context.textBaseline = 'middle'
    const occupiedLabels = [
      {
        left: car.x - 8,
        right: car.x + 8,
        top: car.y - 10,
        bottom: car.y + 10,
      },
    ]
    for (const location of visibleLocations) {
      const maximumTextWidth = width - 24
      const lines = wrapLabel(context, location.name, maximumTextWidth)
      const textWidth = Math.max(
        ...lines.map((line) => context.measureText(line).width),
      )
      const boxWidth = Math.min(width - 16, textWidth + 8)
      const boxHeight = lines.length * 10 + 4
      const { x, y } = location.pixel
      const placements = [
        { left: x + 7, top: y - boxHeight - 4 },
        { left: x - boxWidth - 7, top: y - boxHeight - 4 },
        { left: x + 7, top: y + 4 },
        { left: x - boxWidth - 7, top: y + 4 },
        { left: x - boxWidth / 2, top: y - boxHeight - 8 },
        { left: x - boxWidth / 2, top: y + 8 },
      ]
      const placement = placements.find((candidate) => {
        candidate.left = Math.max(2, Math.min(width - boxWidth - 2, candidate.left))
        candidate.top = Math.max(2, Math.min(height - boxHeight - 2, candidate.top))
        const candidateBox = {
          left: candidate.left,
          right: candidate.left + boxWidth,
          top: candidate.top,
          bottom: candidate.top + boxHeight,
        }
        return !occupiedLabels.some(
          (occupied) =>
            candidateBox.left < occupied.right + 2 &&
            candidateBox.right + 2 > occupied.left &&
            candidateBox.top < occupied.bottom + 2 &&
            candidateBox.bottom + 2 > occupied.top,
        )
      })
      if (!placement) continue

      const box = {
        left: placement.left,
        right: placement.left + boxWidth,
        top: placement.top,
        bottom: placement.top + boxHeight,
      }
      occupiedLabels.push(box)

      context.beginPath()
      context.moveTo(x, y)
      context.lineTo(
        Math.max(box.left, Math.min(x, box.right)),
        Math.max(box.top, Math.min(y, box.bottom)),
      )
      context.strokeStyle = 'rgba(230, 238, 229, 0.55)'
      context.lineWidth = 0.7
      context.stroke()

      context.fillStyle = 'rgba(20, 27, 24, 0.92)'
      context.fillRect(box.left, box.top, boxWidth, boxHeight)
      context.fillStyle = '#f6f3e8'
      context.fillRect(box.left, box.top, 2, boxHeight)
      lines.forEach((line, index) => {
        context.fillText(
          line,
          box.left + 5,
          box.top + 2 + index * 10 + 5,
        )
      })
    }

    context.translate(car.x, car.y)
    context.rotate(-heading)
    context.beginPath()
    context.moveTo(0, -9)
    context.lineTo(6, 7)
    context.lineTo(0, 4)
    context.lineTo(-6, 7)
    context.closePath()
    context.fillStyle = '#f2a74b'
    context.strokeStyle = '#fff4dc'
    context.lineWidth = 1.5
    context.fill()
    context.stroke()
    context.restore()

    context.fillStyle = '#f5f3ed'
    context.font = '600 10px system-ui, sans-serif'
    context.textAlign = 'left'
    context.textBaseline = 'top'
    context.fillText('N', 8, 7)
    context.beginPath()
    context.moveTo(10, 22)
    context.lineTo(10, 13)
    context.lineTo(7, 17)
    context.moveTo(10, 13)
    context.lineTo(13, 17)
    context.strokeStyle = '#f5f3ed'
    context.lineWidth = 1
    context.stroke()
  }

  function update(position, heading, traffic = []) {
    lastState = {
      position: { x: position.x, z: position.z },
      heading,
      traffic,
    }
    draw(lastState.position, heading)
  }

  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      const x = event.clientX - rect.left
      const y = event.clientY - rect.top
      const boundsWidth = Math.max(mapBounds.maxX - mapBounds.minX, 1)
      const boundsHeight = Math.max(mapBounds.maxZ - mapBounds.minZ, 1)
      const baseScale = wholeMap
        ? Math.min(
            (width - 16) / boundsWidth,
            (height - 16) / boundsHeight,
          )
        : (width - 16) / NEARBY_WIDTH_METERS
      const previousScale = baseScale * getZoom()
      const zoomMultiplier = event.deltaY < 0 ? 1.25 : 0.8
      const nextZoom = Math.max(
        wholeMap ? 0.65 : 0.25,
        Math.min(wholeMap ? 48 : 8, getZoom() * zoomMultiplier),
      )
      if (wholeMap && lastState) {
        const centerX = (mapBounds.minX + mapBounds.maxX) / 2 + panX
        const centerZ = (mapBounds.minZ + mapBounds.maxZ) / 2 + panZ
        const worldX = centerX + (x - width / 2) / previousScale
        const worldZ = centerZ + (y - height / 2) / previousScale
        const nextScale = baseScale * nextZoom
        panX =
          worldX -
          (mapBounds.minX + mapBounds.maxX) / 2 -
          (x - width / 2) / nextScale
        panZ =
          worldZ -
          (mapBounds.minZ + mapBounds.maxZ) / 2 -
          (y - height / 2) / nextScale
        wholeMapZoom = nextZoom
      } else {
        nearbyZoom = nextZoom
      }
      updateModeLabel()
      if (lastState) draw(lastState.position, lastState.heading, true)
    },
    { passive: false },
  )

  canvas.addEventListener('pointerdown', (event) => {
    if (!wholeMap || event.button !== 0) return
    dragPointerId = event.pointerId
    lastPointerX = event.clientX
    lastPointerY = event.clientY
    canvas.setPointerCapture(event.pointerId)
    event.preventDefault()
  })
  canvas.addEventListener('pointermove', (event) => {
    if (!wholeMap || event.pointerId !== dragPointerId) return
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    const scale =
      Math.min(
        (width - 16) / Math.max(mapBounds.maxX - mapBounds.minX, 1),
        (height - 16) / Math.max(mapBounds.maxZ - mapBounds.minZ, 1),
      ) * wholeMapZoom
    panX -= (event.clientX - lastPointerX) / scale
    panZ -= (event.clientY - lastPointerY) / scale
    lastPointerX = event.clientX
    lastPointerY = event.clientY
    if (lastState) draw(lastState.position, lastState.heading, true)
  })
  canvas.addEventListener('pointerup', (event) => {
    if (event.pointerId === dragPointerId) dragPointerId = null
  })
  canvas.addEventListener('pointercancel', () => {
    dragPointerId = null
  })

  updateModeLabel()

  return {
    update,
    setWholeMap(enabled) {
      wholeMap = enabled
      nearbyZoom = 1
      wholeMapZoom = 1
      panX = 0
      panZ = 0
      updateModeLabel()
      if (lastState) draw(lastState.position, lastState.heading, true)
    },
  }
}
