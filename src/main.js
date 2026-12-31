import './style.css'
import { initMap } from './map.js'

document.querySelector('#app').innerHTML = `
  <main id="map" aria-label="Interactive map of Rajshahi roads"></main>
  <section id="driving-hud" aria-label="Driving controls">
    <output id="speed" aria-live="polite"><strong>0</strong><span>km/h</span></output>
    <p>W/↑ accelerate · S/↓ brake/reverse · A/D steer · Space handbrake</p>
    <p><kbd>C</kbd> camera · <kbd>M</kbd> nearby/whole map · <kbd>H</kbd> horn · <kbd>N</kbd> sound <strong id="sound-status">ON</strong></p>
    <p><kbd>R</kbd> recover · <kbd>B</kbd> road debug · <kbd>Esc</kbd> menu</p>
    <p>View: <strong id="camera-name">Close chase</strong></p>
    <p>Vehicle: <strong id="vehicle-name">Sports coupe</strong></p>
  </section>
  <aside id="minimap-panel" aria-label="Rajshahi minimap">
    <div id="minimap-heading"><strong>RAJSHAHI</strong><span id="minimap-mode">NEARBY · M</span></div>
    <canvas id="minimap" width="440" height="292" aria-label="North-up OSM roads, river, and named locations. Scroll to zoom; drag to pan the whole map."></canvas>
  </aside>
  <section id="start-screen" class="game-menu" aria-label="Start game">
    <div class="menu-card">
      <p class="eyebrow">RAJSHAHI · OPEN CITY DRIVE</p>
      <h1>Choose your ride</h1>
      <p class="menu-subtitle">Pick a vehicle and a fictional roadside garage to begin.</p>
      <div id="vehicle-options" class="vehicle-options" role="group" aria-label="Vehicle">
        <button class="vehicle-choice selected" type="button" data-vehicle="car">
          <strong>Sports coupe</strong><span>100 km/h · planted and quick</span>
        </button>
        <button class="vehicle-choice" type="button" data-vehicle="motorcycle">
          <strong>Motorcycle</strong><span>85 km/h · light and agile</span>
        </button>
        <button class="vehicle-choice" type="button" data-vehicle="rickshaw">
          <strong>Auto-rickshaw</strong><span>48 km/h · steady and compact</span>
        </button>
      </div>
      <label class="garage-picker" for="garage-select">
        Start at
        <select id="garage-select"></select>
      </label>
      <button id="start-game" class="primary-button" type="button">Start driving</button>
    </div>
  </section>
  <section id="pause-menu" class="game-menu" aria-label="Pause menu" hidden>
    <div class="menu-card pause-card">
      <p class="eyebrow">PAUSED</p>
      <h1>Take a breather</h1>
      <button id="resume-game" class="primary-button" type="button">Resume</button>
      <button id="change-vehicle" class="secondary-button" type="button" hidden>Vehicle selection</button>
    </div>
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
