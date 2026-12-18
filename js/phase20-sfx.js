'use strict';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
};

const Sound = {
  level:Number(store.get('p20-level')??0.7),
  volume(v){this.level=v;store.set('p20-level',v);if(this.master)this.master.gain.value=this.muted?0:v;},
  ctx: null, muted: Boolean(store.get('p20-mute')),
  init() { try { if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)(); if(!this.master){this.master=this.ctx.createGain();this.master.connect(this.ctx.destination);this.volume(this.level);}
      if (this.ctx.state === 'suspended') this.ctx.resume(); } catch (e) {} },
  tone(f, d, w = 'sine', v = .12, delay = 0, slide) {
    const c = this.ctx, t = c.currentTime + delay, o = c.createOscillator(), g = c.createGain();
    o.type = w; o.frequency.setValueAtTime(f, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + d);
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(.0001, t + d);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + d + .02);
  },
  noise(dur, vol, freq) {
    const c = this.ctx, b = c.createBuffer(1, c.sampleRate * dur, c.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = b; f.type = 'bandpass'; f.frequency.value = freq; g.gain.value = vol;
    s.connect(f); f.connect(g); g.connect(this.master); s.start();
  },
  toneDeal(i){
    if(this.ctx&&!this.muted)this.tone(240+i*18,.055,'triangle',.08,i*.09,120);
  },
  play(t) {
    if (!this.ctx || this.muted) return;
    try {
      if(t==='bomb') {this.noise(.3,.55,250);return this.tone(145,.45,'sine',.35,0,35);}
      if(t==='sniper') return [900,1250,1750].forEach((f,i)=>this.tone(f,.1,'sine',.09,i*.09));
      if(['steal','swap','spy'].includes(t))return this.tone(1200,.17,'triangle',.08,0,170);
      if(['shield','mirror','rare'].includes(t)){
        const notes=t==='shield'?[340,750,1660]:t==='mirror'?[1820,1100,2100]:[660,880,990,1320,1760];
        return notes.forEach((f,i)=>this.tone(f,.45,'sine',.075,i*.045));
      }
      if(t==='tick')return this.tone(430,.065,'triangle',.06);
      if(t==='slam'||t==='hit')this.tone(145,.16,'sine',.19,0,52);
      if(t==='round')return [392,523,659].forEach((f,i)=>this.tone(f,.3,'triangle',.1,i*.12));
      if(t==='flip'){this.noise(.04,.4,4300);return this.noise(.14,.3,2600);}
      if (t === 'draw') return this.noise(.12, .4, 2200);
      if (t === 'disc') { this.noise(.1, .5, 1400); return this.tone(180, .08, 'triangle', .08); }
      if (t === 'sel') return this.tone(620, .05, 'sine', .06);
      if (t === 'lay') return [392,494,587,740,880].forEach((f, i) => this.tone(f, .16, 'triangle', .1, i * .07));
      if (t === 'hit') { this.noise(.08, .4, 1800); return this.tone(740, .1, 'triangle', .09); }
      if (t === 'skip') return [300, 240, 180].forEach((f, i) => this.tone(f, .12, 'square', .08, i * .08));
      if (t === 'turn') return [660, 880].forEach((f, i) => this.tone(f, .1, 'sine', .1, i * .1));
      if(t==='deal')return this.noise(.07,.25,1800+((this.deals=(this.deals||0)+1)%10)*95);
      if (t === 'win') return [523, 659, 784, 1047].forEach((f, i) => this.tone(f, .2, 'sine', .12, i * .14));
      if (t === 'lose') return [300, 220, 150].forEach((f, i) => this.tone(f, .3, 'sawtooth', .1, i * .18));
      this.tone(440, .08);
    } catch (e) {}
  }
};
document.addEventListener('pointerdown', () => Sound.init());
