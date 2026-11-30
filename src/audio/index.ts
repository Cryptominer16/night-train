import type { IAudioEngine } from '../types/game';

interface ContinuousNodes {
  rumbleSource: AudioBufferSourceNode;
  rumbleFilter: BiquadFilterNode;
  rumbleGain: GainNode;
  wheelOscillator: OscillatorNode;
  wheelGain: GainNode;
  squealOscillator: OscillatorNode;
  squealGain: GainNode;
}

type AudioContextConstructor = new () => AudioContext;

function audioContextConstructor(): AudioContextConstructor | null {
  const host = globalThis as typeof globalThis & {
    webkitAudioContext?: AudioContextConstructor;
  };
  return host.AudioContext ?? host.webkitAudioContext ?? null;
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, finite(value)));
}

/**
 * Procedural, asset-free sound engine. `init()` is intentionally the only method
 * that creates an AudioContext, so callers can invoke it from an explicit user
 * gesture and safely call every other method before browser audio is available.
 */
export class WebAudioEngine implements IAudioEngine {
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private continuous: ContinuousNodes | null = null;
  private muted = false;
  private initializationAttempted = false;

  init(): void {
    if (this.context || this.initializationAttempted) return;
    this.initializationAttempted = true;

    try {
      const Constructor = audioContextConstructor();
      if (!Constructor) return;
      const context = new Constructor();
      const masterGain = context.createGain();
      masterGain.gain.value = this.muted ? 0 : 0.7;
      masterGain.connect(context.destination);

      this.context = context;
      this.masterGain = masterGain;
      this.continuous = this.createContinuousNodes(context, masterGain);
      // A suspended context is harmless. Browsers will resume it when init() was
      // called from a user gesture; rejected resume promises must never affect play.
      void context.resume().catch(() => undefined);
    } catch {
      this.context = null;
      this.masterGain = null;
      this.continuous = null;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    const context = this.context;
    const master = this.masterGain;
    if (!context || !master) return;
    try {
      master.gain.setTargetAtTime(this.muted ? 0 : 0.7, context.currentTime, 0.015);
    } catch {
      // Unsupported or partially implemented Web Audio hosts remain silent.
    }
  }

  updateContinuous(speedKmh: number, curveWarningRatio: number, braking: boolean): void {
    const context = this.context;
    const nodes = this.continuous;
    if (!context || !nodes || this.muted) return;

    try {
      const speed = clamp(Math.abs(speedKmh), 0, 420);
      const motion = clamp(speed / 220, 0, 1);
      const warning = clamp((finite(curveWarningRatio) - 0.72) / 0.5, 0, 1);
      const squeal = braking ? Math.max(0.18, warning) : warning * 0.72;
      const now = context.currentTime;

      nodes.rumbleGain.gain.setTargetAtTime(0.012 + motion * 0.1, now, 0.06);
      nodes.rumbleFilter.frequency.setTargetAtTime(55 + motion * 250, now, 0.06);
      nodes.wheelGain.gain.setTargetAtTime(0.002 + motion * 0.026, now, 0.06);
      nodes.wheelOscillator.frequency.setTargetAtTime(24 + motion * 105, now, 0.06);
      nodes.squealGain.gain.setTargetAtTime(squeal * 0.09, now, 0.035);
      nodes.squealOscillator.frequency.setTargetAtTime(760 + speed * 4.4 + warning * 540, now, 0.035);
    } catch {
      // Keep the game running when a browser stops or invalidates an audio graph.
    }
  }

  playSwitchClick(): void {
    this.tone(210, 0.045, 'square', 0.12, 90);
    this.tone(660, 0.035, 'triangle', 0.08, 260, 0.018);
  }

  playPassengerChime(happy: boolean): void {
    if (happy) {
      this.tone(880, 0.14, 'sine', 0.11, 1320);
      this.tone(1320, 0.13, 'sine', 0.08, 1760, 0.1);
    } else {
      this.tone(480, 0.17, 'triangle', 0.09, 330);
      this.tone(330, 0.2, 'triangle', 0.07, 260, 0.11);
    }
  }

  playDerailCrash(): void {
    this.noiseBurst(0.32, 0.2, 95);
    this.tone(84, 0.42, 'sawtooth', 0.19, 38);
    this.tone(1260, 0.18, 'square', 0.07, 170, 0.025);
  }

  playLevelComplete(success: boolean): void {
    if (success) {
      this.tone(523.25, 0.16, 'triangle', 0.1, 659.25);
      this.tone(659.25, 0.16, 'triangle', 0.1, 783.99, 0.12);
      this.tone(783.99, 0.34, 'triangle', 0.12, 1046.5, 0.24);
    } else {
      this.tone(330, 0.2, 'sawtooth', 0.11, 210);
      this.tone(210, 0.35, 'sawtooth', 0.12, 110, 0.18);
    }
  }

  private createContinuousNodes(context: AudioContext, destination: AudioNode): ContinuousNodes {
    const rumbleSource = context.createBufferSource();
    rumbleSource.buffer = this.createNoiseBuffer(context, 1.5);
    rumbleSource.loop = true;
    const rumbleFilter = context.createBiquadFilter();
    rumbleFilter.type = 'lowpass';
    rumbleFilter.frequency.value = 70;
    const rumbleGain = context.createGain();
    rumbleGain.gain.value = 0;
    rumbleSource.connect(rumbleFilter);
    rumbleFilter.connect(rumbleGain);
    rumbleGain.connect(destination);
    rumbleSource.start();

    const wheelOscillator = context.createOscillator();
    wheelOscillator.type = 'triangle';
    wheelOscillator.frequency.value = 24;
    const wheelGain = context.createGain();
    wheelGain.gain.value = 0;
    wheelOscillator.connect(wheelGain);
    wheelGain.connect(destination);
    wheelOscillator.start();

    const squealOscillator = context.createOscillator();
    squealOscillator.type = 'sawtooth';
    squealOscillator.frequency.value = 760;
    const squealGain = context.createGain();
    squealGain.gain.value = 0;
    squealOscillator.connect(squealGain);
    squealGain.connect(destination);
    squealOscillator.start();

    return { rumbleSource, rumbleFilter, rumbleGain, wheelOscillator, wheelGain, squealOscillator, squealGain };
  }

  private createNoiseBuffer(context: AudioContext, durationSec: number): AudioBuffer {
    const frames = Math.max(1, Math.floor(context.sampleRate * durationSec));
    const buffer = context.createBuffer(1, frames, context.sampleRate);
    const output = buffer.getChannelData(0);
    // A compact deterministic LCG makes the texture stable without loading media.
    let seed = 0x4e54524e;
    for (let index = 0; index < output.length; index += 1) {
      seed = (1664525 * seed + 1013904223) >>> 0;
      output[index] = ((seed / 0xffffffff) * 2 - 1) * 0.72;
    }
    return buffer;
  }

  private tone(
    frequency: number,
    durationSec: number,
    type: OscillatorType,
    peakGain: number,
    endFrequency: number,
    delaySec = 0,
  ): void {
    const context = this.context;
    const destination = this.masterGain;
    if (!context || !destination || this.muted) return;

    try {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const start = context.currentTime + Math.max(0, delaySec);
      const end = start + Math.max(0.01, durationSec);
      oscillator.type = type;
      oscillator.frequency.setValueAtTime(Math.max(1, frequency), start);
      oscillator.frequency.exponentialRampToValueAtTime(Math.max(1, endFrequency), end);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peakGain), start + Math.min(0.012, durationSec * 0.25));
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      oscillator.connect(gain);
      gain.connect(destination);
      oscillator.start(start);
      oscillator.stop(end + 0.02);
    } catch {
      // One-shots are optional feedback, so Web Audio failures stay isolated.
    }
  }

  private noiseBurst(durationSec: number, gainAmount: number, cutoffHz: number): void {
    const context = this.context;
    const destination = this.masterGain;
    if (!context || !destination || this.muted) return;

    try {
      const source = context.createBufferSource();
      source.buffer = this.createNoiseBuffer(context, durationSec);
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = cutoffHz;
      const gain = context.createGain();
      const start = context.currentTime;
      const end = start + durationSec;
      gain.gain.setValueAtTime(Math.max(0.0001, gainAmount), start);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      source.connect(filter);
      filter.connect(gain);
      gain.connect(destination);
      source.start(start);
      source.stop(end + 0.02);
    } catch {
      // Unsupported hosts should behave as a silent sound engine.
    }
  }
}
