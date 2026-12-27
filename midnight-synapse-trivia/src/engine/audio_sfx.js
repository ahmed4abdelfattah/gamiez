/**
 * Procedural Web Audio SFX + Dual-Engine Multilingual Audio Player
 *  1) Plays audio_url (MP3/OGG) if provided
 *  2) Automatically falls back to Web Speech API (window.speechSynthesis)
 *     using BCP-47 lang_code + spoken_text with zero 404 failures.
 */

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  _ensureCtx() {
    if (this.muted) return null;
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) this.ctx = new AudioCtx();
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setMuted(m) {
    this.muted = Boolean(m);
  }

  tone(freq, dur = 0.08, type = 'sine', gainVal = 0.08, slideTo = null) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + dur);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(gainVal, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  playClick() {
    this.tone(520, 0.055, 'triangle', 0.07, 420);
  }

  playWheelTick() {
    this.tone(760, 0.032, 'triangle', 0.045, 520);
  }

  playTick(urgent = false) {
    this.tone(urgent ? 880 : 620, 0.045, urgent ? 'square' : 'sine', urgent ? 0.038 : 0.024);
  }

  playCorrect() {
    this.tone(523.25, 0.12, 'triangle', 0.09);
    setTimeout(() => this.tone(659.25, 0.14, 'triangle', 0.09), 65);
    setTimeout(() => this.tone(783.99, 0.22, 'triangle', 0.1), 130);
  }

  playWrong() {
    this.tone(240, 0.18, 'sawtooth', 0.05, 165);
    setTimeout(() => this.tone(185, 0.22, 'triangle', 0.06, 130), 90);
  }

  playStreak() {
    const notes = [587.33, 739.99, 880, 1174.66];
    notes.forEach((n, i) => setTimeout(() => this.tone(n, 0.18, 'triangle', 0.085), i * 55));
  }

  playStageIntro() {
    this.tone(293.66, 0.16, 'triangle', 0.08);
    setTimeout(() => this.tone(440, 0.2, 'triangle', 0.09), 90);
    setTimeout(() => this.tone(587.33, 0.32, 'sine', 0.1), 180);
  }

  playVictory() {
    const fanfare = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
    const delays = [0, 100, 200, 320, 480, 590];
    fanfare.forEach((f, i) => setTimeout(() => this.tone(f, i === 5 ? 0.55 : 0.16, 'triangle', 0.1), delays[i]));
  }
}

export const sfx = new SoundEngine();

export class DualAudioPlayer {
  constructor() {
    this.currentAudio = null;
    this.isPlaying = false;
  }

  stop() {
    this.isPlaying = false;
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.currentTime = 0;
      } catch {}
      this.currentAudio = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
  }

  async play(question, onStateChange = () => {}) {
    this.stop();
    if (!question) return { engine: 'none', ok: false };

    const finish = (engine, ok) => {
      this.isPlaying = false;
      onStateChange({ playing: false, engine, ok });
    };

    // 1. Primary: real audio_url (MP3/OGG) if provided
    if (question.audio_url) {
      try {
        const audio = new Audio(question.audio_url);
        this.currentAudio = audio;
        this.isPlaying = true;
        onStateChange({ playing: true, engine: 'file' });
        await new Promise((resolve, reject) => {
          audio.onended = () => resolve();
          audio.onerror = () => reject(new Error('AUDIO_URL_FAILED'));
          audio.play().catch(reject);
        });
        finish('file', true);
        return { engine: 'file', ok: true };
      } catch {
        this.currentAudio = null;
        // Fall through cleanly to Web Speech API
      }
    }

    // 2. Built-in Fallback: Web Speech API with exact BCP-47 lang_code
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && question.spoken_text) {
      return new Promise((resolve) => {
        try {
          const utter = new SpeechSynthesisUtterance(question.spoken_text);
          utter.lang = question.lang_code || 'en-US';
          utter.rate = utter.lang.startsWith('ar') ? 0.96 : 0.9;
          utter.pitch = 1.0;

          const voices = window.speechSynthesis.getVoices() || [];
          const exact = voices.find((v) => v.lang && v.lang.toLowerCase() === utter.lang.toLowerCase());
          const prefix = voices.find(
            (v) => v.lang && v.lang.toLowerCase().startsWith(utter.lang.split('-')[0].toLowerCase())
          );
          if (exact || prefix) utter.voice = exact || prefix;

          let settled = false;
          const done = (ok) => {
            if (settled) return;
            settled = true;
            finish('speech', ok);
            resolve({ engine: 'speech', ok });
          };

          this.isPlaying = true;
          onStateChange({ playing: true, engine: 'speech' });
          utter.onend = () => done(true);
          utter.onerror = () => done(false);
          window.speechSynthesis.speak(utter);

          // Safety timeout in headless/voice-less browsers so UI equalizer always settles
          setTimeout(() => done(true), Math.min(4800, Math.max(1600, question.spoken_text.length * 75)));
        } catch {
          finish('speech', false);
          resolve({ engine: 'speech', ok: false });
        }
      });
    }

    finish('simulated', true);
    return { engine: 'simulated', ok: false };
  }
}

export const speechPlayer = new DualAudioPlayer();
