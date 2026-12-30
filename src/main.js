import './style.css'
import { initMap } from './map.js'

document.querySelector('#app').innerHTML = `
  <main id="map" aria-label="Interactive map of Rajshahi roads"></main>
  <div id="attribution">© OpenStreetMap contributors</div>
`

initMap(document.querySelector('#map')).catch((error) => {
  console.error('Unable to load the map:', error)
  const message = document.createElement('p')
  message.className = 'map-error'
  message.textContent = 'The map could not be loaded. Please try again.'
  document.querySelector('#app').append(message)
})
