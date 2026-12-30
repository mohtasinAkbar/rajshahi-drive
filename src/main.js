import './style.css'
import { initMap } from './map.js'

document.querySelector('#app').innerHTML = `
  <main id="map" aria-label="Interactive map of Rajshahi roads"></main>
  <section id="driving-hud" aria-label="Driving controls">
    <output id="speed" aria-live="polite"><strong>0</strong><span>km/h</span></output>
    <p>W/S or ↑/↓ drive · A/D or ←/→ steer · Space brake</p>
    <p><kbd>C</kbd> camera · <kbd>R</kbd> reset</p>
  </section>
  <div id="attribution">© OpenStreetMap contributors</div>
`

initMap(document.querySelector('#map')).catch((error) => {
  console.error('Unable to load the map:', error)
  const message = document.createElement('p')
  message.className = 'map-error'
  message.textContent = 'The map could not be loaded. Please try again.'
  document.querySelector('#app').append(message)
})
