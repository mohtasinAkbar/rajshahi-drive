import './style.css'
import { initMap } from './map.js'

document.querySelector('#app').innerHTML = `
  <main id="map" aria-label="Interactive map of Rajshahi roads"></main>
  <section id="driving-hud" aria-label="Driving controls">
    <output id="speed" aria-live="polite"><strong>0</strong><span>km/h</span></output>
    <p>W/S or ↑/↓ drive · A/D or ←/→ steer · Space brake</p>
    <p><kbd>C</kbd> camera · <kbd>M</kbd> nearby/whole map · wheel zoom · drag to pan whole map</p>
    <p><kbd>R</kbd> reset · <kbd>B</kbd> road debug</p>
    <p>View: <strong id="camera-name">Close chase</strong></p>
  </section>
  <aside id="minimap-panel" aria-label="Rajshahi minimap">
    <div id="minimap-heading"><strong>RAJSHAHI</strong><span id="minimap-mode">NEARBY · M</span></div>
    <canvas id="minimap" width="440" height="292" aria-label="North-up OSM roads, river, and named locations. Scroll to zoom; drag to pan the whole map."></canvas>
  </aside>
  <div id="attribution">© OpenStreetMap contributors</div>
`

initMap(document.querySelector('#map')).catch((error) => {
  console.error('Unable to load the map:', error)
  const message = document.createElement('p')
  message.className = 'map-error'
  message.textContent = 'The map could not be loaded. Please try again.'
  document.querySelector('#app').append(message)
})
