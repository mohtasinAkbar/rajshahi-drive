export function createVehicleAudio(onMuteChange = () => {}) {
  let context = null
  let master = null
  let engineGain = null
  let engineFilter = null
  let engineOscillator = null
  let engineSubOscillator = null
  let hornGain = null
  let hornOscillators = []
  let noiseGain = null
  let noiseFilter = null
  let muted = false
  let previousGear = 0
  let previousBrake = false
  let previousCrash = false

  function makeNoiseSource() {
    const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate)
    const samples = buffer.getChannelData(0)
    for (let index = 0; index < samples.length; index += 1) {
      samples[index] = Math.random() * 2 - 1
    }
    const source = context.createBufferSource()
    source.buffer = buffer
    source.loop = true
    return source
  }

  async function unlock() {
    if (!context) {
      const AudioContextClass = window.AudioContext ?? window.webkitAudioContext
      if (!AudioContextClass) throw new Error('Web Audio API is not supported')
      context = new AudioContextClass()
      master = context.createGain()
      master.gain.value = muted ? 0 : 0.3
      master.connect(context.destination)

      engineOscillator = context.createOscillator()
      engineOscillator.type = 'sawtooth'
      engineFilter = context.createBiquadFilter()
      engineFilter.type = 'lowpass'
      engineFilter.frequency.value = 250
      engineGain = context.createGain()
      engineGain.gain.value = 0.035
      engineOscillator.connect(engineFilter).connect(engineGain).connect(master)
      engineOscillator.start()

      engineSubOscillator = context.createOscillator()
      engineSubOscillator.type = 'triangle'
      engineSubOscillator.frequency.value = 28
      engineSubOscillator.connect(engineGain)
      engineSubOscillator.start()

      const noise = makeNoiseSource()
      noiseFilter = context.createBiquadFilter()
      noiseFilter.type = 'bandpass'
      noiseFilter.frequency.value = 1250
      noiseGain = context.createGain()
      noiseGain.gain.value = 0
      noise.connect(noiseFilter).connect(noiseGain).connect(master)
      noise.start()

      hornGain = context.createGain()
      hornGain.gain.value = 0
      for (const frequency of [410, 515]) {
        const oscillator = context.createOscillator()
        oscillator.type = 'square'
        oscillator.frequency.value = frequency
        oscillator.connect(hornGain)
        oscillator.start()
        hornOscillators.push(oscillator)
      }
      hornGain.connect(master)
    }

    if (context.state === 'suspended') await context.resume()
  }

  function setTarget(parameter, value, time = 0.08) {
    if (!context || !parameter) return
    parameter.setTargetAtTime(value, context.currentTime, time)
  }

  function playImpact(strength = 1) {
    if (!context) return
    const now = context.currentTime
    const thud = context.createOscillator()
    const gain = context.createGain()
    thud.type = 'sine'
    thud.frequency.setValueAtTime(82 + Math.min(strength, 4) * 13, now)
    thud.frequency.exponentialRampToValueAtTime(28, now + 0.18)
    gain.gain.setValueAtTime(Math.min(0.42, 0.12 + strength * 0.06), now)
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22)
    thud.connect(gain).connect(master)
    thud.start(now)
    thud.stop(now + 0.23)
  }

  function playShift() {
    if (!context) return
    const now = context.currentTime
    const shift = context.createOscillator()
    const gain = context.createGain()
    shift.type = 'triangle'
    shift.frequency.setValueAtTime(380, now)
    shift.frequency.exponentialRampToValueAtTime(95, now + 0.09)
    gain.gain.setValueAtTime(0.09, now)
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11)
    shift.connect(gain).connect(master)
    shift.start(now)
    shift.stop(now + 0.12)
  }

  function update({ speedKmh = 0, throttle = 0, skid = 0, braking = false, impact = false }) {
    if (!context || context.state !== 'running') return
    const absoluteSpeed = Math.abs(speedKmh)
    const gear = Math.min(5, Math.floor(absoluteSpeed / 24))
    if (gear !== previousGear) {
      if (absoluteSpeed > 3) playShift()
      previousGear = gear
    }

    const rpm = 42 + absoluteSpeed * 1.8 + Math.max(0, throttle) * 34
    setTarget(engineOscillator.frequency, rpm)
    setTarget(engineSubOscillator.frequency, rpm * 0.5)
    setTarget(engineFilter.frequency, 160 + absoluteSpeed * 4.5)
    setTarget(engineGain.gain, 0.024 + Math.min(0.075, Math.abs(throttle) * 0.055))
    setTarget(noiseGain.gain, Math.max(Math.min(skid, 1) * 0.11, braking ? 0.018 : 0))
    if (braking && !previousBrake && absoluteSpeed > 2) playImpact(0.35)
    if (impact && !previousCrash) playImpact(2)
    previousBrake = braking
    previousCrash = impact
  }

  function setHorn(enabled) {
    if (context && hornGain) setTarget(hornGain.gain, enabled ? 0.1 : 0, 0.025)
  }

  function toggleMuted() {
    muted = !muted
    if (context && master) setTarget(master.gain, muted ? 0 : 0.3, 0.03)
    onMuteChange(muted)
    return muted
  }

  return {
    unlock,
    update,
    setHorn,
    toggleMuted,
    get muted() {
      return muted
    },
  }
}
