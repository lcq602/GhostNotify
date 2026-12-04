class SoundPlayer {
  constructor() {
    this.ctx = null;
    this.enabled = true;
  }

  init() {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
  }

  play(priority = 'normal') {
    if (!this.enabled) return;
    try {
      this.init();
      if (!this.ctx) return;
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }

      const now = this.ctx.currentTime;
      if (priority === 'critical' || priority === 'high') {
        // Slightly brighter alert chime for high/critical messages
        this.playTone(1174.66, now, 0.14, 'sine', 0.12);
        this.playTone(1567.98, now + 0.08, 0.22, 'sine', 0.13);
        this.playTone(2349.32, now + 0.08, 0.12, 'sine', 0.024);
      } else {
        // Gentle macOS-like dual-tone chime
        this.playTone(1046.5, now, 0.15, 'sine', 0.09);
        this.playTone(2093, now, 0.09, 'sine', 0.02);
        this.playTone(1396.9, now + 0.075, 0.22, 'sine', 0.1);
      }
    } catch {
      // ignore audio autoplay restrictions
    }
  }

  playTone(freq, startTime, duration, waveType = 'sine', maxGain = 0.1) {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = waveType;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.exponentialRampToValueAtTime(maxGain, startTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);

    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // ignore
      }
    };

    osc.start(startTime);
    osc.stop(startTime + duration + 0.04);
  }
}

export const soundPlayer = new SoundPlayer();
