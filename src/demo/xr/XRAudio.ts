import * as THREE from "three";

/**
 * The sound of being small.
 *
 * Everything here is synthesized on the spot — no samples to download — and
 * positioned in the room, so a strand plucked behind your left shoulder rings
 * behind your left shoulder, and her footsteps arrive from where she actually
 * is. Created lazily on the button press that starts the session, which is the
 * user gesture browsers want before they let audio out.
 */

// A minor pentatonic spread over three octaves: whatever you strum, it agrees
// with itself. Long strands sit low, short ones high.
const HARP_SEMITONES = [0, 3, 5, 7, 10, 12, 15, 17, 19, 22, 24, 27, 29, 31];
const HARP_ROOT_HZ = 110; // A2

export class XRAudio {
  readonly context: AudioContext;
  private readonly master: GainNode;
  private readonly reverbSend: GainNode;
  private readonly harpNotes: AudioBuffer[] = [];
  private readonly tickBuffer: AudioBuffer;
  private readonly breathBuffer: AudioBuffer;
  private lastTickAt = 0;

  constructor() {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.context = new Ctor();
    this.master = this.context.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(this.context.destination);

    // A cheap cave: a long feedback delay smeared through a lowpass. Inside a
    // glass jar, everything comes back to you a little.
    this.reverbSend = this.context.createGain();
    this.reverbSend.gain.value = 0.32;
    const delay = this.context.createDelay(1);
    delay.delayTime.value = 0.083;
    const feedback = this.context.createGain();
    feedback.gain.value = 0.62;
    const damp = this.context.createBiquadFilter();
    damp.type = "lowpass";
    damp.frequency.value = 2200;
    this.reverbSend.connect(delay);
    delay.connect(damp);
    damp.connect(feedback);
    feedback.connect(delay);
    damp.connect(this.master);

    for (const semitone of HARP_SEMITONES) {
      this.harpNotes.push(this.karplusStrong(HARP_ROOT_HZ * 2 ** (semitone / 12), 2.6));
    }
    this.tickBuffer = this.noiseBurst(0.045, 90);
    this.breathBuffer = this.noiseBurst(2.4, 1.6);
  }

  resume(): void {
    if (this.context.state === "suspended") void this.context.resume();
  }

  suspend(): void {
    if (this.context.state === "running") void this.context.suspend();
  }

  /** Keeps the listener in the head, facing where the head faces. */
  updateListener(head: THREE.Vector3, forward: THREE.Vector3, up: THREE.Vector3, metresPerUnit: number): void {
    const listener = this.context.listener;
    const t = this.context.currentTime;
    // Panners work in metres; at giant scale the world is shrunk, so distances
    // are converted before they reach the audio graph.
    this.scale = metresPerUnit;
    if (listener.positionX) {
      listener.positionX.setValueAtTime(head.x * metresPerUnit, t);
      listener.positionY.setValueAtTime(head.y * metresPerUnit, t);
      listener.positionZ.setValueAtTime(head.z * metresPerUnit, t);
      listener.forwardX.setValueAtTime(forward.x, t);
      listener.forwardY.setValueAtTime(forward.y, t);
      listener.forwardZ.setValueAtTime(forward.z, t);
      listener.upX.setValueAtTime(up.x, t);
      listener.upY.setValueAtTime(up.y, t);
      listener.upZ.setValueAtTime(up.z, t);
    } else {
      listener.setPosition(head.x * metresPerUnit, head.y * metresPerUnit, head.z * metresPerUnit);
      listener.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
    }
  }

  private scale = 1;

  /**
   * A plucked strand. `length01` picks the note (0 = longest, lowest), and the
   * velocity of the hand that crossed it sets how hard it rings.
   */
  harp(at: THREE.Vector3, length01: number, velocity: number): void {
    const index = Math.round(THREE.MathUtils.clamp(1 - length01, 0, 1) * (this.harpNotes.length - 1));
    const source = this.context.createBufferSource();
    source.buffer = this.harpNotes[index];
    source.playbackRate.value = 1 + (Math.random() - 0.5) * 0.004;
    const gain = this.context.createGain();
    gain.gain.value = THREE.MathUtils.clamp(0.12 + velocity * 0.18, 0.12, 0.55);
    const panner = this.panner(at, 1.2);
    source.connect(gain).connect(panner);
    panner.connect(this.master);
    gain.connect(this.reverbSend);
    source.start();
  }

  /** One claw meeting silk: a dry chitinous click, from where it happened. */
  footstep(at: THREE.Vector3, loudness: number): void {
    const now = this.context.currentTime;
    if (now - this.lastTickAt < 0.07 || loudness < 0.02) return;
    this.lastTickAt = now;
    const source = this.context.createBufferSource();
    source.buffer = this.tickBuffer;
    source.playbackRate.value = 0.7 + Math.random() * 0.6;
    const band = this.context.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = 1400 + Math.random() * 2200;
    band.Q.value = 3.5;
    const gain = this.context.createGain();
    gain.gain.value = Math.min(0.9, loudness);
    const panner = this.panner(at, 0.8);
    source.connect(band).connect(gain).connect(panner);
    panner.connect(this.master);
    source.start();
  }

  /** A slow exhale from beyond the glass. For the eye. */
  breath(at: THREE.Vector3): void {
    const source = this.context.createBufferSource();
    source.buffer = this.breathBuffer;
    source.playbackRate.value = 0.45;
    const low = this.context.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 420;
    const gain = this.context.createGain();
    gain.gain.value = 0.55;
    const panner = this.panner(at, 6);
    source.connect(low).connect(gain).connect(panner);
    panner.connect(this.master);
    gain.connect(this.reverbSend);
    source.start();
  }

  /** A soft rising shimmer for changing size. */
  whoosh(growing: boolean): void {
    const now = this.context.currentTime;
    const osc = this.context.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(growing ? 880 : 110, now);
    osc.frequency.exponentialRampToValueAtTime(growing ? 70 : 1320, now + 1.4);
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.16, now + 0.25);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.5);
    osc.connect(gain).connect(this.master);
    gain.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 1.6);
  }

  dispose(): void {
    void this.context.close();
  }

  private panner(at: THREE.Vector3, refDistance: number): PannerNode {
    const panner = this.context.createPanner();
    panner.panningModel = "HRTF";
    panner.distanceModel = "inverse";
    panner.refDistance = refDistance;
    panner.rolloffFactor = 1.1;
    const t = this.context.currentTime;
    const s = this.scale;
    if (panner.positionX) {
      panner.positionX.setValueAtTime(at.x * s, t);
      panner.positionY.setValueAtTime(at.y * s, t);
      panner.positionZ.setValueAtTime(at.z * s, t);
    } else {
      panner.setPosition(at.x * s, at.y * s, at.z * s);
    }
    return panner;
  }

  private karplusStrong(frequency: number, seconds: number): AudioBuffer {
    const rate = this.context.sampleRate;
    const length = Math.floor(rate * seconds);
    const buffer = this.context.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);
    const period = Math.max(2, Math.round(rate / frequency));
    const ring = new Float32Array(period);
    for (let i = 0; i < period; i += 1) ring[i] = Math.random() * 2 - 1;
    let index = 0;
    // Slightly brighter decay than a guitar: silk is thin and very taut.
    const decay = 0.9965;
    for (let i = 0; i < length; i += 1) {
      const next = (index + 1) % period;
      const value = decay * 0.5 * (ring[index] + ring[next]);
      data[i] = ring[index];
      ring[index] = value;
      index = next;
    }
    // A short fade so the tail never clicks.
    const fade = Math.floor(rate * 0.05);
    for (let i = 0; i < fade; i += 1) data[length - 1 - i] *= i / fade;
    return buffer;
  }

  private noiseBurst(seconds: number, decayRate: number): AudioBuffer {
    const rate = this.context.sampleRate;
    const length = Math.floor(rate * seconds);
    const buffer = this.context.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      const t = i / rate;
      const envelope = decayRate > 10
        ? Math.exp(-t * decayRate)
        : Math.sin(Math.PI * (t / seconds)) ** 2;
      data[i] = (Math.random() * 2 - 1) * envelope;
    }
    return buffer;
  }
}
