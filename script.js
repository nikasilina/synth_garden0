'use strict';

// Synth Garden: all interface, sound and plant logic lives in this file.
const $ = selector => document.querySelector(selector);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const midiFrequency = midi => 440 * 2 ** ((midi - 69) / 12);
const noteNames = { 48: 'C3', 55: 'G3', 57: 'A3', 60: 'C4', 62: 'D4', 64: 'E4', 67: 'G4', 69: 'A4', 72: 'C5', 74: 'D5', 76: 'E5' };
const scaleNotes = [60, 62, 64, 67, 69, 72, 74, 76];
const editNotes = [null, 60, 62, 64, 67, 69, 72];
const letters = 'ASDFGHJK';

const voices = [
  { type: 'flute', color: '#abd9b7', level: .48, pan: -.55, on: true },
  { type: 'bell', color: '#b8a4df', level: .42, pan: .55, on: true },
  { type: 'pad', color: '#e4a6bd', level: .38, pan: 0, on: true }
];
const timbres = {
  flute: { attack: .10, release: 1.35, partials: [[1, .24], [2, .028]] },
  bell: { attack: .025, release: 2.2, partials: [[1, .22], [2, .045], [3, .012]] },
  pad: { attack: .55, release: 3.2, partials: [[.5, .15, -3], [1, .095, 3]] }
};
const effects = [
  ['REVERB', '#dcdf96', ['Size', 'Decay', 'Mix'], [.6, .6, .25]],
  ['CHORUS', '#a9bdeb', ['Rate', 'Depth', 'Mix'], [.3, .5, .3]],
  ['DELAY / ECHO', '#ecad77', ['Time', 'Feedback', 'Mix'], [.35, .35, .3]],
  ['EASING', '#d4a0d0', ['Curve', 'Duration'], [.65, .5]],
  ['DISTORTION', '#e58b79', ['Drive', 'Mix'], [.35, .4]],
  ['LOW-PASS FILTER', '#a3c6a1', ['Cutoff', 'Resonance'], [.7, .15]],
  ['HIGH-PASS FILTER', '#8dc8c7', ['Cutoff', 'Resonance'], [.15, .1]],
  ['TREMOLO', '#e6c882', ['Rate', 'Depth'], [.4, .5]],
  ['VIBRATO', '#b0a4eb', ['Rate', 'Depth'], [.4, .3]],
  ['FLANGER', '#87b7df', ['Rate', 'Depth', 'Feedback'], [.3, .4, .3]],
  ['BITCRUSHER', '#d79ba7', ['Bit depth', 'Downsample'], [.6, .25]],
  ['STEREO PAN', '#b9ce89', ['Position', 'Width'], [.5, .7]]
].map(([name, color, labels, values]) => ({ name, color, labels, values, on: false }));
const fx = index => effects[index].on ? effects[index].values : null;

// Three independent lanes, 16 half-beat steps per pattern. null means a rest.
const patternLibrary = [
  [
    [60, null, 64, null, 67, 64, null, 62, 60, null, 69, null, 67, 64, 62, null],
    [64, null, 67, 69, null, 72, 69, null, 67, null, 64, 62, null, 60, 62, null],
    [67, 64, null, 62, 60, null, 64, null, 69, null, 67, 64, null, 62, 60, null]
  ],
  [
    [null, null, 72, null, null, null, 67, null, null, 69, null, null, 64, null, null, null],
    [null, 67, null, null, 72, null, 69, null, null, null, 64, null, null, 67, null, null],
    [72, null, null, 69, null, null, 67, null, 64, null, null, null, 67, null, 72, null]
  ],
  [
    [60, null, null, null, null, null, null, null, 67, null, null, null, null, null, null, null],
    [64, null, null, null, null, null, null, null, 69, null, null, null, null, null, null, null],
    [67, null, null, null, null, null, null, null, 60, null, null, null, null, null, null, null]
  ]
];
const patterns = patternLibrary.map(library => [...library[0]]);
const patternNumbers = [0, 0, 0];
const pendingPatterns = new Map();
let selectedLane = 0;

// 8 bars per part, 4 beats per bar: about 1:47 for a full form at 72 BPM.
const phases = [
  { name: 'SEED', gains: [.9, 0, .28], cutoff: [2300, 2200, 800], lift: 0 },
  { name: 'GROW', gains: [.85, .55, .55], cutoff: [3500, 3400, 1200], lift: 0 },
  { name: 'BLOOM', gains: [.9, .8, .7], cutoff: [5200, 4800, 1900], lift: 0 },
  { name: 'REST', gains: [.6, .25, .48], cutoff: [1900, 2400, 700], lift: 0 }
];
const stepsPerBar = 8;
const stepsPerPhase = 64;
let autoMode = true;
let phaseIndex = 0;
let phaseStep = 0;
let pendingPhase = null;
let playing = false;
let starting = false;
let epoch = 0;
let schedulerTimer;
let nextStepTime = 0;
let globalStep = 0;
let uiStep = -1;
let uiPhase = 0;
let visualEvents = [];
let ctx;
let master;
let mix;
let channels = [];
let nodes = {};
let modulators = [];
let activeNotes = new Set();
let reverbTimer;
let reverbKey = '';
let distortionKey = '';
let crusherLoading = false;
let lastInteraction = 0;

// Audio routing: oscillator → envelope → per-voice tone/echo/pan/meter → shared FX.
function gain(value = 1) {
  const node = ctx.createGain();
  node.gain.value = value;
  return node;
}

function modulate(parameter, rate, depth) {
  const oscillator = ctx.createOscillator();
  const amount = gain(depth);
  oscillator.frequency.value = rate;
  oscillator.connect(amount).connect(parameter);
  oscillator.start();
  const item = { oscillator, amount };
  modulators.push(item);
  return item;
}

function easeValue(progress) {
  const setting = fx(3);
  if (!setting) return progress;
  const smooth = progress * progress * (3 - 2 * progress);
  return progress * (1 - setting[0]) + smooth * setting[0];
}

function ramp(parameter, target, time, duration = .18) {
  if (parameter.cancelAndHoldAtTime) parameter.cancelAndHoldAtTime(time);
  else {
    const current = parameter.value;
    parameter.cancelScheduledValues(time);
    parameter.setValueAtTime(current, time);
  }
  if (!fx(3)) {
    parameter.linearRampToValueAtTime(target, time + duration);
    return;
  }
  const from = parameter.value;
  const curve = new Float32Array(24);
  for (let i = 0; i < curve.length; i++) curve[i] = from + (target - from) * easeValue(i / (curve.length - 1));
  parameter.setValueCurveAtTime(curve, time, duration);
}

function transitionDuration() {
  return fx(3) ? .3 + effects[3].values[1] * 3 : .22;
}

function createChannel(voice) {
  const input = gain();
  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = 4000;
  const echo = ctx.createDelay(2);
  const feedback = gain(.18);
  const wet = gain(0);
  const output = gain();
  const pan = ctx.createStereoPanner();
  pan.pan.value = voice.pan;
  const meter = ctx.createAnalyser();
  meter.fftSize = 256;
  input.connect(tone).connect(output);
  tone.connect(echo).connect(wet).connect(output);
  echo.connect(feedback).connect(echo);
  output.connect(pan).connect(meter).connect(mix);
  return { input, tone, echo, feedback, wet, output, pan, meter, samples: new Float32Array(256), energy: 0 };
}

function parallelDelay(input, name, maximum = 2) {
  const output = gain();
  const delay = ctx.createDelay(maximum);
  const feedback = gain(0);
  const wet = gain(0);
  input.connect(output);
  input.connect(delay).connect(wet).connect(output);
  delay.connect(feedback).connect(delay);
  nodes[name] = { delay, feedback, wet };
  return output;
}

async function ensureAudio() {
  if (ctx && ctx.state !== 'closed') {
    await ctx.resume();
    return;
  }
  const Engine = window.AudioContext || window.webkitAudioContext;
  if (!Engine) throw new Error('В этом браузере нет Web Audio. Открой проект в современном браузере.');
  ctx = new Engine();
  // Resume from the click before waiting for anything else.
  const resumed = ctx.resume();
  mix = gain(.8);
  nodes.distortion = ctx.createWaveShaper();
  nodes.low = ctx.createBiquadFilter();
  nodes.low.type = 'lowpass';
  nodes.high = ctx.createBiquadFilter();
  nodes.high.type = 'highpass';
  nodes.crushInput = gain();
  nodes.crushOutput = gain();
  mix.connect(nodes.distortion).connect(nodes.low).connect(nodes.high).connect(nodes.crushInput);
  nodes.crushInput.connect(nodes.crushOutput);
  let tail = parallelDelay(nodes.crushOutput, 'chorus');
  nodes.chorusMod = modulate(nodes.chorus.delay.delayTime, .6, .003);
  tail = parallelDelay(tail, 'flanger');
  nodes.flangerMod = modulate(nodes.flanger.delay.delayTime, .3, .002);
  // Distinct echo lines are in the voice channels, before the shared effects.
  nodes.reverb = ctx.createConvolver();
  nodes.reverbWet = gain(0);
  const reverbOutput = gain();
  tail.connect(reverbOutput);
  tail.connect(nodes.reverb).connect(nodes.reverbWet).connect(reverbOutput);
  nodes.tremolo = gain();
  reverbOutput.connect(nodes.tremolo);
  nodes.tremoloMod = modulate(nodes.tremolo.gain, 4, 0);
  nodes.pan = ctx.createStereoPanner();
  nodes.tremolo.connect(nodes.pan);
  nodes.limiter = ctx.createDynamicsCompressor();
  nodes.limiter.threshold.value = -18;
  nodes.limiter.ratio.value = 6;
  nodes.pan.connect(nodes.limiter);
  master = gain(Number($('#volume').value));
  nodes.limiter.connect(master).connect(ctx.destination);
  channels = voices.map(createChannel);
  updateEffects();
  applyPhase(ctx.currentTime);
  await resumed;
}

function rebuildReverb() {
  if (!ctx || !fx(0)) return;
  const context = ctx;
  const [size, decay] = effects[0].values;
  const key = `${size}:${decay}`;
  if (reverbKey === key) return;
  const length = Math.ceil(context.sampleRate * (.3 + size * 3));
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / length) ** (1.5 + decay * 4);
  }
  nodes.reverb.buffer = buffer;
  reverbKey = key;
}

async function ensureCrusher() {
  if (!ctx || crusherLoading || nodes.crusher) return;
  crusherLoading = true;
  const context = ctx;
  try {
    let crusher;
    if (context.audioWorklet && window.AudioWorkletNode) {
      const processor = `class GardenCrusher extends AudioWorkletProcessor {
        static get parameterDescriptors() { return [{name:'bits',defaultValue:12,automationRate:'k-rate'},{name:'hold',defaultValue:1,automationRate:'k-rate'}]; }
        constructor() { super(); this.counter=0; this.held=[]; }
        process(inputs,outputs,params) {
          const input=inputs[0],output=outputs[0]; if(!input[0])return true;
          const q=2**params.bits[0],hold=Math.max(1,Math.round(params.hold[0]));
          for(let i=0;i<output[0].length;i++) { const tick=this.counter++%hold===0;
            for(let c=0;c<output.length;c++) { if(tick)this.held[c]=Math.round((input[c]||input[0])[i]*q)/q; output[c][i]=this.held[c]||0; }
          } return true;
        }
      } registerProcessor('garden-crusher',GardenCrusher);`;
      const url = URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }));
      try {
        await context.audioWorklet.addModule(url);
        crusher = new AudioWorkletNode(context, 'garden-crusher', { outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
      } catch {
        // Local file URLs can require the compatible path below.
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    if (!crusher && context.state !== 'closed') {
      crusher = context.createScriptProcessor(1024, 2, 2);
      let counter = 0;
      const held = [0, 0];
      crusher.onaudioprocess = event => {
        const settings = fx(10) || [1, 0];
        const q = 2 ** (2 + Math.round(settings[0] * 14));
        const hold = 1 + Math.round(settings[1] * 30);
        const input = [event.inputBuffer.getChannelData(0), event.inputBuffer.getChannelData(1)];
        const output = [event.outputBuffer.getChannelData(0), event.outputBuffer.getChannelData(1)];
        for (let i = 0; i < output[0].length; i++) {
          const tick = counter++ % hold === 0;
          for (let channel = 0; channel < 2; channel++) {
            if (tick) held[channel] = Math.round(input[channel][i] * q) / q;
            output[channel][i] = held[channel];
          }
        }
      };
    }
    if (ctx !== context || context.state === 'closed') { crusher?.disconnect(); return; }
    nodes.crusher = crusher;
    crusherLoading = false;
    updateCrusher();
  } catch (error) {
    showError(`Не удалось включить Bitcrusher: ${error.message}`);
  } finally {
    crusherLoading = false;
  }
}

function updateCrusher() {
  if (!ctx || !nodes.crusher) return;
  const enabled = Boolean(fx(10));
  if (enabled !== nodes.crusherConnected) {
    nodes.crushInput.disconnect();
    nodes.crusher.disconnect();
    if (enabled) nodes.crushInput.connect(nodes.crusher).connect(nodes.crushOutput);
    else nodes.crushInput.connect(nodes.crushOutput);
    nodes.crusherConnected = enabled;
  }
  if (nodes.crusher.parameters) {
    nodes.crusher.parameters.get('bits').value = 2 + Math.round(effects[10].values[0] * 14);
    nodes.crusher.parameters.get('hold').value = 1 + Math.round(effects[10].values[1] * 30);
  }
}

function updateEffects() {
  sceneDirty = true;
  wakeFrame();
  if (!ctx || !master) return;
  const time = ctx.currentTime;
  const distortion = fx(4);
  const key = distortion ? distortion.join(':') : 'off';
  if (key !== distortionKey) {
    if (distortion) {
      const curve = new Float32Array(1024);
      const drive = 1 + distortion[0] * 40;
      for (let i = 0; i < curve.length; i++) {
        const x = i * 2 / (curve.length - 1) - 1;
        curve[i] = x * (1 - distortion[1]) + Math.tanh(x * drive) * distortion[1];
      }
      nodes.distortion.curve = curve;
    } else nodes.distortion.curve = null;
    distortionKey = key;
  }
  nodes.low.frequency.setTargetAtTime(fx(5) ? 80 * 250 ** effects[5].values[0] : ctx.sampleRate * .45, time, .03);
  nodes.low.Q.value = fx(5) ? effects[5].values[1] * 12 : 0;
  nodes.high.frequency.setTargetAtTime(fx(6) ? 20 * 500 ** effects[6].values[0] : 10, time, .03);
  nodes.high.Q.value = fx(6) ? effects[6].values[1] * 12 : 0;
  for (const [index, name, modulation] of [[1, 'chorus', 'chorusMod'], [9, 'flanger', 'flangerMod']]) {
    const settings = effects[index].values;
    const active = effects[index].on;
    nodes[name].wet.gain.setTargetAtTime(active ? (index === 1 ? settings[2] * .6 : .4) : 0, time, .03);
    nodes[name].delay.delayTime.value = index === 1 ? .018 : .006;
    nodes[name].feedback.gain.value = active && index === 9 ? settings[2] * .65 : 0;
    nodes[modulation].oscillator.frequency.value = .1 + settings[0] * 3;
    nodes[modulation].amount.gain.value = active ? .0001 + settings[1] * (index === 1 ? .009 : .004) : 0;
  }
  nodes.reverbWet.gain.setTargetAtTime(fx(0) ? effects[0].values[2] * .6 : 0, time, .04);
  clearTimeout(reverbTimer);
  if (fx(0)) reverbTimer = setTimeout(rebuildReverb, 100);
  nodes.tremolo.gain.value = fx(7) ? 1 - effects[7].values[1] * .4 : 1;
  nodes.tremoloMod.amount.gain.value = fx(7) ? effects[7].values[1] * .4 : 0;
  nodes.tremoloMod.oscillator.frequency.value = .5 + effects[7].values[0] * 10;
  nodes.pan.pan.setTargetAtTime(fx(11) ? (effects[11].values[0] - .5) * 1.4 : 0, time, .04);
  channels.forEach((channel, index) => {
    channel.pan.pan.setTargetAtTime(voices[index].pan * (fx(11) ? .2 + effects[11].values[1] : 1), time, .04);
    channel.echo.delayTime.setTargetAtTime(.08 + effects[2].values[0] * (index === 1 ? 1 : .75), time, .03);
    channel.wet.gain.setTargetAtTime(fx(2) ? effects[2].values[2] * .5 : 0, time, .03);
    channel.feedback.gain.value = fx(2) ? .15 + effects[2].values[1] * .5 : 0;
  });
  if (fx(10) && !nodes.crusher) void ensureCrusher();
  updateCrusher();
}

function applyPhase(time, fade = 1) {
  const phase = phases[phaseIndex];
  channels.forEach((channel, index) => {
    const level = phase.gains[index] * fade * (voices[index].on ? 1 : 0) * voices[index].level;
    ramp(channel.output.gain, level, time, transitionDuration());
    ramp(channel.tone.frequency, phase.cutoff[index], time, transitionDuration());
  });
}

function soundNote(midi, lane, time, velocity = 1) {
  if (!ctx || ctx.state !== 'running' || !voices[lane].on || voices[lane].level === 0) return;
  const preset = timbres[voices[lane].type];
  if (activeNotes.size + preset.partials.length > 64) return;
  const frequency = midiFrequency(midi);
  for (const [ratio, amplitude, cents = 0] of preset.partials) {
    const oscillator = ctx.createOscillator();
    const envelope = gain(0);
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency * ratio;
    oscillator.detune.value = cents;
    const attack = preset.attack * (fx(3) ? .7 + effects[3].values[1] * 1.5 : 1);
    const end = time + attack + preset.release;
    const peak = amplitude * velocity;
    envelope.gain.setValueAtTime(0, time);
    envelope.gain.linearRampToValueAtTime(peak, time + attack);
    envelope.gain.exponentialRampToValueAtTime(.00001, end);
    envelope.gain.linearRampToValueAtTime(0, end + .04);
    oscillator.connect(envelope).connect(channels[lane].input);
    let vibrato;
    if (fx(8)) {
      vibrato = modulate(oscillator.detune, 1 + effects[8].values[0] * 10, effects[8].values[1] * 35);
    }
    const item = { oscillator, envelope, vibrato, lane };
    activeNotes.add(item);
    oscillator.onended = () => disposeNote(item);
    oscillator.start(time);
    oscillator.stop(end + .06);
  }
  visualEvents.push({ type: 'note', time, midi, lane, velocity });
  wakeFrame();
}

function disposeNote(item) {
  if (!activeNotes.delete(item)) return;
  item.oscillator.disconnect();
  item.envelope.disconnect();
  if (item.vibrato) {
    item.vibrato.oscillator.stop();
    item.vibrato.oscillator.disconnect();
    item.vibrato.amount.disconnect();
    modulators = modulators.filter(modulator => modulator !== item.vibrato);
  }
}

async function liveNote(midi) {
  if (document.hidden) return;
  lastInteraction = performance.now();
  const request = epoch;
  try {
    await ensureAudio();
    if (request !== epoch || document.hidden) return;
    master.gain.setTargetAtTime(Number($('#volume').value), ctx.currentTime, .02);
    // In a live gesture all enabled voices are audible, even outside their AUTO entrance.
    if (!playing) {
      channels.forEach((channel, index) => ramp(channel.output.gain, voices[index].on ? voices[index].level : 0, ctx.currentTime, .05));
    }
    ramp(channels[selectedLane].output.gain, voices[selectedLane].level * (voices[selectedLane].on ? 1 : 0), ctx.currentTime, .05);
    soundNote(midi, selectedLane, ctx.currentTime + .015, .8);
    lastInteraction = performance.now();
  } catch (error) { if (request === epoch) showError(error.message); }
}

function shouldPlay(lane, position) {
  if (phaseIndex === 0) return lane === 0 ? position % 4 === 0 : lane === 2 && position % 16 === 0;
  if (phaseIndex === 1) return lane !== 1 || position % 4 === 2;
  if (phaseIndex === 2) return true;
  if (position >= 48) return false;
  if (lane === 1) return position < 16;
  return lane === 2 ? position % 16 === 0 : position % 4 === 0;
}

function commitPatterns() {
  for (const [lane, pattern] of pendingPatterns) patterns[lane] = [...pattern];
  pendingPatterns.clear();
}

function scheduleStep(time) {
  if (globalStep % stepsPerBar === 0) {
    commitPatterns();
    if (pendingPhase !== null) {
      phaseIndex = pendingPhase;
      phaseStep = 0;
      pendingPhase = null;
    } else if (phaseStep >= stepsPerPhase) {
      if (autoMode) phaseIndex = (phaseIndex + 1) % phases.length;
      phaseStep = 0;
    }
    const fade = phaseIndex === 3 ? Math.max(0, 1 - phaseStep / 56) : 1;
    applyPhase(time, fade);
  }
  const localStep = phaseStep % 16;
  visualEvents.push({ type: 'step', time, step: localStep, phase: phaseIndex, progress: phaseStep / stepsPerPhase });
  const phrase = Math.floor(phaseStep / 16);
  for (let lane = 0; lane < voices.length; lane++) {
    const midi = patterns[lane][localStep];
    if (midi === null || !shouldPlay(lane, phaseStep)) continue;
    // Alternate octave and harmonic foundation across phrases, not one repeated unison loop.
    const octave = lane === 2 ? -12 : (phaseIndex === 2 && lane === 0 && phrase % 2 ? 12 : 0);
    const harmony = lane === 2 && phrase % 2 ? -3 : 0;
    soundNote(midi + octave + harmony, lane, time, lane === 1 ? .72 : .85);
  }
  phaseStep++;
  globalStep++;
}

function scheduler() {
  if (!playing || !ctx || document.hidden) return;
  // If the audio device stalls, do not pile up timers or unlimited notes.
  let scheduled = 0;
  while (nextStepTime < ctx.currentTime + .09 && scheduled < 8) {
    scheduleStep(nextStepTime);
    nextStepTime += 30 / Number($('#bpm').value);
    scheduled++;
  }
  if (nextStepTime < ctx.currentTime) nextStepTime = ctx.currentTime + .03;
  schedulerTimer = setTimeout(scheduler, 25);
}

async function startPlaying() {
  if (playing || starting || document.hidden) return;
  starting = true;
  lastInteraction = performance.now();
  lastAudioAdvance = lastInteraction;
  lastAudioTime = -1;
  const request = epoch;
  try {
    await ensureAudio();
    if (request !== epoch || document.hidden) { if (ctx?.state === 'running') await ctx.suspend(); return; }
    if (ctx.state !== 'running') throw new Error('Браузер ещё не разрешил звук. Нажми PLAY ещё раз.');
    clearError();
    playing = true;
    phaseStep = 0;
    globalStep = 0;
    visualEvents = [];
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setValueAtTime(Number($('#volume').value), ctx.currentTime);
    nextStepTime = ctx.currentTime + .04;
    $('#play').textContent = 'PLAYING';
    $('#play').setAttribute('aria-pressed', 'true');
    $('#status').textContent = 'Композиция играет';
    lastInteraction = performance.now();
    scheduler();
    wakeFrame();
  } catch (error) { showError(error.message); }
  finally { starting = false; }
}

function stopAudio(close = true) {
  epoch++;
  playing = false;
  starting = false;
  clearTimeout(schedulerTimer);
  clearTimeout(reverbTimer);
  commitPatterns();
  visualEvents = [];
  uiStep = -1;
  phaseIndex = 0;
  phaseStep = 0;
  pendingPhase = null;
  uiPhase = 0;
  renderPhase();
  $('#play').textContent = 'PLAY';
  $('#play').setAttribute('aria-pressed', 'false');
  $('#status').textContent = 'Звук выключен';
  if (ctx) {
    if (master) {
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setValueAtTime(0, ctx.currentTime);
    }
    for (const item of [...activeNotes]) {
      try { item.oscillator.stop(); } catch { /* Already ended. */ }
      disposeNote(item);
    }
    if (ctx.state !== 'closed') void (close ? ctx.close() : ctx.suspend()).catch(() => {});
  }
  if (close) {
    for (const item of modulators) {
      try { item.oscillator.stop(); } catch { /* Context can already be closed. */ }
      item.oscillator.disconnect();
      item.amount.disconnect();
    }
    ctx = null;
    master = null;
    channels = [];
    nodes = {};
    modulators = [];
    reverbKey = '';
    distortionKey = '';
    crusherLoading = false;
  }
  voiceEnergy.fill(0);
  sceneDirty = true;
  renderSequence();
  wakeFrame();
}

function showError(message) {
  $('#audio-error').textContent = message;
  $('#audio-error').hidden = false;
}

function clearError() { $('#audio-error').hidden = true; }

// Compact UI. Controls stay behind the same coloured chips.
const voiceElements = [];
voices.forEach((voice, index) => {
  const element = document.createElement('div');
  element.className = 'voice';
  element.style.setProperty('--c', voice.color);
  element.innerHTML = `
    <div class="voice-title">
      <button class="voice-open" aria-expanded="false" title="Громкость голоса ${index + 1}; стерео ${index === 0 ? 'слева' : index === 1 ? 'справа' : 'по центру'}">VOICE 0${index + 1}</button>
      <button class="wave-tag" aria-label="Выбрать тембр голоса ${index + 1}">${voice.type.toUpperCase()}</button>
      <button class="power" aria-label="Включить голос ${index + 1}" aria-pressed="true">●</button>
    </div>
    <div class="voice-controls">
      <label>Level <output>${Math.round(voice.level * 100)}%</output><input aria-label="Громкость голоса ${index + 1}" type="range" min="0" max="1" step="0.01" value="${voice.level}"></label>
    </div>`;
  $('#voices').append(element);
  voiceElements.push(element);
  element.querySelector('.voice-open').onclick = event => {
    const expanded = element.classList.toggle('expanded');
    event.currentTarget.setAttribute('aria-expanded', expanded);
  };
  element.querySelector('.power').onclick = event => {
    voice.on = !voice.on;
    event.currentTarget.classList.toggle('off', !voice.on);
    event.currentTarget.setAttribute('aria-pressed', voice.on);
    if (ctx) {
      applyPhase(ctx.currentTime);
      if (!voice.on) {
        for (const item of [...activeNotes]) {
          if (item.lane === index) { try { item.oscillator.stop(); } catch { /* Ended. */ } disposeNote(item); }
        }
      }
    }
    sceneDirty = true;
  };
  element.querySelector('.wave-tag').onclick = () => {
    const types = Object.keys(timbres);
    voice.type = types[(types.indexOf(voice.type) + 1) % types.length];
    element.querySelector('.wave-tag').textContent = voice.type.toUpperCase();
  };
  element.querySelector('input').oninput = event => {
    voice.level = Number(event.target.value);
    element.querySelector('output').textContent = `${Math.round(voice.level * 100)}%`;
    if (ctx) applyPhase(ctx.currentTime);
  };
});

effects.forEach((effect, index) => {
  const element = document.createElement('div');
  element.className = 'effect';
  element.style.setProperty('--c', effect.color);
  element.innerHTML = `
    <div class="effect-head"><button class="name" aria-expanded="false" aria-pressed="false">${effect.name}</button></div>
    <div class="params">${effect.labels.map((label, parameter) => `
      <label>${label}<output>${Math.round(effect.values[parameter] * 100)}%</output>
        <input aria-label="${effect.name}: ${label}" type="range" min="0" max="1" step="0.01" value="${effect.values[parameter]}">
      </label>`).join('')}</div>`;
  $('#effects').append(element);
  element.querySelector('.name').onclick = event => {
    effect.on = !effect.on;
    element.classList.toggle('on', effect.on);
    element.classList.toggle('expanded', effect.on);
    event.currentTarget.setAttribute('aria-pressed', effect.on);
    event.currentTarget.setAttribute('aria-expanded', effect.on);
    updateEffects();
    if (ctx && index === 3) applyPhase(ctx.currentTime);
  };
  element.querySelectorAll('input').forEach((input, parameter) => {
    input.oninput = () => {
      effect.values[parameter] = Number(input.value);
      input.previousElementSibling.textContent = `${Math.round(Number(input.value) * 100)}%`;
      updateEffects();
      if (ctx && index === 3) applyPhase(ctx.currentTime);
    };
  });
});

const noteButtons = [];
scaleNotes.forEach((midi, index) => {
  const button = document.createElement('button');
  button.className = `chip ${['pink', 'blue', 'yellow', 'mint', 'orange', 'blue', 'pink', 'mint'][index]}`;
  button.textContent = letters[index];
  button.title = `${noteNames[midi]} · клавиша ${letters[index]} · голос ${selectedLane + 1}`;
  button.setAttribute('aria-label', `Сыграть ${noteNames[midi]}`);
  button.onclick = () => void liveNote(midi);
  $('#keys').append(button);
  noteButtons.push(button);
});

function queuePattern(lane, pattern) {
  if (playing) pendingPatterns.set(lane, [...pattern]);
  else patterns[lane] = [...pattern];
  renderSequence();
}

const laneButtons = [];
voices.forEach((voice, index) => {
  const button = document.createElement('button');
  button.className = 'chip';
  button.style.setProperty('--c', voice.color);
  button.textContent = `0${index + 1}`;
  button.title = `Редактировать секвенцию и играть голосом ${index + 1}`;
  button.onclick = () => { selectedLane = index; renderSequence(); };
  $('#sequence-tabs').append(button);
  laneButtons.push(button);
});

const stepButtons = [];
for (let index = 0; index < 16; index++) {
  const button = document.createElement('button');
  button.className = 'sequence-step';
  button.onclick = () => {
    const sequence = [...(pendingPatterns.get(selectedLane) || patterns[selectedLane])];
    patternNumbers[selectedLane] = -1;
    sequence[index] = editNotes[(editNotes.indexOf(sequence[index]) + 1) % editNotes.length];
    queuePattern(selectedLane, sequence);
  };
  button.oncontextmenu = event => {
    event.preventDefault();
    const sequence = [...(pendingPatterns.get(selectedLane) || patterns[selectedLane])];
    patternNumbers[selectedLane] = -1;
    sequence[index] = null;
    queuePattern(selectedLane, sequence);
  };
  $('#steps').append(button);
  stepButtons.push(button);
}

function renderSequence() {
  const sequence = pendingPatterns.get(selectedLane) || patterns[selectedLane];
  for (let index = 0; index < 16; index++) {
    const button = stepButtons[index];
    button.textContent = sequence[index] === null ? '—' : noteNames[sequence[index]];
    button.classList.toggle('rest', sequence[index] === null);
    button.classList.toggle('current', index === uiStep && playing);
    button.setAttribute('aria-label', `Шаг ${index + 1}: ${sequence[index] === null ? 'пауза' : noteNames[sequence[index]]}. Нажать — следующая нота.`);
  }
  laneButtons.forEach((button, index) => button.setAttribute('aria-pressed', index === selectedLane));
  $('#steps').style.setProperty('--c', voices[selectedLane].color);
  $('#pattern-button').textContent = patternNumbers[selectedLane] < 0 ? 'CUSTOM' : `PATTERN ${patternNumbers[selectedLane] + 1}`;
  $('#queue-status').textContent = pendingPatterns.has(selectedLane) ? 'Со следующего такта' : '';
}

$('#sequence-button').onclick = () => {
  const panel = $('#sequence-panel');
  panel.hidden = !panel.hidden;
  $('#sequence-button').setAttribute('aria-expanded', !panel.hidden);
};
$('#pattern-button').onclick = () => {
  patternNumbers[selectedLane] = (patternNumbers[selectedLane] + 1) % 3;
  queuePattern(selectedLane, patternLibrary[selectedLane][patternNumbers[selectedLane]]);
};
function randomizePattern() {
  const previous = pendingPatterns.get(selectedLane) || patterns[selectedLane];
  const density = selectedLane === 2 ? .18 : selectedLane === 1 ? .4 : .7;
  const sequence = previous.map(() => Math.random() < density ? editNotes[1 + Math.floor(Math.random() * (editNotes.length - 1))] : null);
  sequence[0] = 60;
  sequence[15] = null;
  // Random only chooses scale notes and keeps a final breath.
  patternNumbers[selectedLane] = -1;
  queuePattern(selectedLane, sequence);
}
$('#random-button').onclick = randomizePattern;

const phaseButtons = [];
phases.forEach((phase, index) => {
  const button = document.createElement('button');
  button.className = 'phase-chip';
  button.textContent = phase.name;
  button.title = `${['Прорастание', 'Развитие', 'Цветение', 'Затихание'][index]}: переключить со следующего такта`;
  button.onclick = () => {
    if (playing) pendingPhase = index;
    else { phaseIndex = index; phaseStep = 0; uiPhase = index; }
    renderPhase();
  };
  $('#phase-buttons').append(button);
  phaseButtons.push(button);
});

function renderPhase(progress = 0) {
  phaseButtons.forEach((button, index) => {
    button.classList.toggle('active', index === uiPhase);
    button.classList.toggle('pending', index === pendingPhase);
    button.setAttribute('aria-pressed', index === uiPhase);
  });
  $('#form-progress').style.setProperty('--progress', `${clamp(progress * 100, 0, 100)}%`);
  $('#form-progress').setAttribute('aria-valuenow', Math.round(progress * 100));
}

$('#mode-button').onclick = () => {
  autoMode = !autoMode;
  $('#mode-button').textContent = autoMode ? 'AUTO' : 'LIVE';
  $('#mode-button').setAttribute('aria-pressed', autoMode);
};
$('#play').onclick = () => void startPlaying();
$('#stop').onclick = () => stopAudio();
$('#seed').onclick = () => void liveNote(scaleNotes[Math.floor(Math.random() * scaleNotes.length)]);
$('#volume').oninput = () => {
  if (ctx && master) master.gain.setTargetAtTime(Number($('#volume').value), ctx.currentTime, .02);
};
$('#tempo-button').onclick = () => {
  $('#tempo-panel').hidden = !$('#tempo-panel').hidden;
  $('#tempo-button').setAttribute('aria-expanded', !$('#tempo-panel').hidden);
};
$('#bpm').oninput = () => { $('#bpmout').textContent = `${$('#bpm').value} BPM`; };

addEventListener('keydown', event => {
  if (event.repeat || /INPUT|SELECT|TEXTAREA/.test(event.target.tagName) || event.ctrlKey || event.metaKey || event.altKey) return;
  const index = letters.indexOf(event.key.toUpperCase());
  if (index >= 0) {
    event.preventDefault();
    void liveNote(scaleNotes[index]);
    noteButtons[index].classList.add('down');
  } else if (event.code === 'Space' && event.target.tagName !== 'BUTTON') {
    event.preventDefault();
    if (playing || starting) stopAudio(); else void startPlaying();
  } else if (event.key.toLowerCase() === 'r') randomizePattern();
  else if (/^[123]$/.test(event.key)) { selectedLane = Number(event.key) - 1; renderSequence(); }
});
addEventListener('keyup', () => noteButtons.forEach(button => button.classList.remove('down')));
addEventListener('pagehide', () => stopAudio());
addEventListener('beforeunload', () => stopAudio());

// Garden: each plant belongs to one audible voice. Metered sound drives its bloom.
const canvas = $('#garden');
const drawing = canvas.getContext('2d');
const voiceEnergy = [0, 0, 0];
const plants = [];
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false;
let width = 0;
let height = 0;
let sceneDirty = true;
let frameId = 0;
let previousFrame = 0;
let previousMeter = 0;
let previousIndicators = 0;
let lastAudioTime = 0;
let lastAudioAdvance = 0;

function resize() {
  const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
  width = canvas.clientWidth;
  height = canvas.clientHeight;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  drawing.setTransform(ratio, 0, 0, ratio, 0, 0);
  sceneDirty = true;
  wakeFrame();
}

function addPlant(midi = 60, lane = 0, initial = false, edge = 0) {
  const angle = Math.random() * Math.PI * 2;
  const radius = Math.sqrt(Math.random()) * .9;
  plants.push({
    x: edge ? edge * (.85 + Math.random() * .23) : Math.cos(angle) * radius * .85 + voices[lane].pan * .22,
    y: edge ? (Math.random() - .5) * 1.4 : Math.sin(angle) * radius,
    lane,
    midi,
    large: Math.random() > .73,
    height: initial ? 32 + Math.random() * 65 : clamp(28 + (midi - 48) * 1.8 + Math.random() * 15, 24, 125),
    born: performance.now() - (initial ? 10000 : 0),
    hit: initial ? -10000 : performance.now(),
    velocity: 0,
    phase: Math.random() * Math.PI * 2,
    branches: Array.from({ length: 7 }, () => Math.random()),
    colorIndex: Math.floor(Math.random() * 100)
  });
  if (plants.length > 112) plants.shift();
  sceneDirty = true;
}

function seedGarden(initial = true) {
  plants.length = 0;
  for (let index = 0; index < 80; index++) addPlant(60, index % 3, initial);
  for (const edge of [-1, 1]) for (let index = 0; index < 9; index++) addPlant(60, index % 3, initial, edge);
  wakeFrame();
}
$('#reset').onclick = () => seedGarden(false);

function processVisualEvents() {
  if (!ctx) return;
  const due = [];
  const future = [];
  for (const event of visualEvents) (event.time <= ctx.currentTime ? due : future).push(event);
  visualEvents = future;
  for (const event of due) {
    if (event.type === 'step') {
      uiStep = event.step;
      uiPhase = event.phase;
      renderPhase(event.progress);
      if (!$('#sequence-panel').hidden) renderSequence();
    } else if (voices[event.lane].on && voices[event.lane].level > 0 && Number($('#volume').value) > 0) {
      addPlant(event.midi, event.lane);
      const now = performance.now();
      for (const plant of plants) {
        if (plant.lane === event.lane) {
          plant.hit = now;
          plant.velocity = event.velocity;
        }
      }
    }
  }
}

function measureVoices() {
  channels.forEach((channel, index) => {
    channel.meter.getFloatTimeDomainData(channel.samples);
    let energy = 0;
    for (const sample of channel.samples) energy += sample * sample;
    channel.energy = clamp(Math.sqrt(energy / channel.samples.length) * 16, 0, 1);
    voiceEnergy[index] = voiceEnergy[index] * .6 + channel.energy * .4;
  });
}

function drawPlant(plant, time, colors, offset = 0, alpha = 1) {
  const growthTime = fx(3) ? 400 + effects[3].values[1] * 5500 : 800;
  let growth = clamp((time - plant.born) / growthTime, 0, 1);
  growth = easeValue(growth);
  if (fx(10)) {
    const steps = 4 + Math.round(effects[10].values[0] * 18);
    growth = Math.floor(growth * steps) / steps;
  }
  if (growth <= 0) return;
  const radius = Math.min(width * .29, height * .35);
  const pan = fx(11) ? (effects[11].values[0] - .5) * radius * .5 : 0;
  const x = width / 2 + plant.x * radius + offset + pan;
  const y = height * .50 + plant.y * radius;
  const energy = voiceEnergy[plant.lane] * Number($('#volume').value);
  const pulse = energy * .8;
  const stemHeight = plant.height * growth * (plant.large ? 1 : .48) * Math.min(1, radius / 210);
  const chorus = fx(1);
  const vibrato = fx(8);
  const sway = reducedMotion ? 0 : (chorus ? Math.sin(time * .001 * Math.PI * 2 * (.1 + chorus[0] * 3) + plant.phase) * chorus[1] * 7 : 0) + (vibrato ? Math.sin(time * .001 * Math.PI * 2 * (1 + vibrato[0] * 10) + plant.phase) * vibrato[1] * 3 : 0);
  const color = colors.length ? colors[plant.colorIndex % colors.length] : '#ffffff';
  drawing.save();
  drawing.globalAlpha = alpha * (.5 + pulse * .45);
  drawing.lineWidth = fx(6) ? .3 + (1 - effects[6].values[0]) * .45 : .65;
  drawing.strokeStyle = '#a1acae';

  function line(ax, ay, bx, by) {
    drawing.beginPath();
    drawing.moveTo(ax, ay);
    if (fx(4)) drawing.lineTo((ax + bx) / 2 + effects[4].values[0] * 8, (ay + by) / 2);
    if (fx(9)) drawing.quadraticCurveTo(ax + Math.sin(time * .001 * Math.PI * 2 * (.1 + effects[9].values[0] * 3) + plant.phase) * effects[9].values[1] * 13, (ay + by) / 2, bx, by);
    else drawing.lineTo(bx, by);
    drawing.stroke();
  }

  function flower(bx, by, size) {
    const tremolo = fx(7) && !reducedMotion ? 1 + Math.sin(time * .001 * Math.PI * 2 * (.5 + effects[7].values[0] * 10)) * effects[7].values[1] * .3 : 1;
    size *= growth * (1 + pulse * .75) * tremolo;
    if (size < .05) return;
    drawing.fillStyle = color;
    drawing.beginPath();
    drawing.ellipse(bx, by, size * .65, size, .15, 0, Math.PI * 2);
    drawing.fill();
    if (fx(0) && effects[0].values[2] > .01) {
      const opacity = drawing.globalAlpha;
      drawing.globalAlpha *= effects[0].values[2] * .2;
      drawing.beginPath();
      drawing.arc(bx, by, size * (2 + effects[0].values[0] * 3), 0, Math.PI * 2);
      drawing.fill();
      drawing.globalAlpha = opacity;
      drawing.fillRect(bx + Math.sin(plant.phase) * 9, by - 8, 1, 1);
    }
  }

  line(x, y, x + sway, y - stemHeight);
  flower(x + sway, y - stemHeight, plant.large ? 1.8 : 1.3);
  if (plant.large) {
    const count = fx(5) ? Math.max(2, Math.round(effects[5].values[0] * 7)) : 7;
    for (let branch = 0; branch < count; branch++) {
      const random = plant.branches[branch];
      const side = branch % 2 ? 1 : -1;
      const start = .3 + branch / count * .48;
      const bx = x + sway * start;
      const by = y - stemHeight * start;
      const length = (11 + random * 20) * growth * (fx(6) ? 1 - effects[6].values[0] * .7 : 1);
      const ex = bx + side * length;
      const ey = by - length * (.7 + random * .45);
      line(bx, by, ex, ey);
      flower(ex, ey, 1.5 + random * .8);
      for (let twig = 0; twig < 2; twig++) {
        const fraction = .48 + twig * .23;
        const tx = bx + (ex - bx) * fraction;
        const ty = by + (ey - by) * fraction;
        const xx = tx + side * (4 + random * 8) * growth;
        const yy = ty - (8 + random * 9) * growth;
        line(tx, ty, xx, yy);
        flower(xx, yy, 1.3 + random * .5);
      }
      if (chorus) {
        drawing.globalAlpha *= .4;
        line(bx + 3, by, ex + 3 + sway * .5, ey - 2);
        flower(ex + 3, ey - 2, 1.2);
        drawing.globalAlpha /= .4;
      }
    }
  }
  drawing.restore();
}

function frame(time) {
  frameId = 0;
  if (document.hidden) return;
  if (time - previousFrame < 1000 / 24) { wakeFrame(); return; }
  previousFrame = time;
  processVisualEvents();
  if (ctx && time - previousMeter > 70) { measureVoices(); previousMeter = time; }
  const growing = plants.some(plant => time - plant.born < (fx(3) ? 400 + effects[3].values[1] * 5500 : 800));
  const animated = !reducedMotion && Boolean(fx(1) || fx(7) || fx(8) || fx(9));
  const sounding = voiceEnergy.some(energy => energy > .004);
  if (sceneDirty || growing || sounding || animated || playing) {
    drawing.clearRect(0, 0, width, height);
    const colors = effects.filter(effect => effect.on).map(effect => effect.color);
    for (const plant of plants) {
      if (fx(2)) drawPlant(plant, time, colors, 20 + effects[2].values[0] * 35, .18);
      drawPlant(plant, time, colors);
    }
    sceneDirty = false;
  }
  if (time - previousIndicators > 120) {
    voiceElements.forEach((element, index) => element.style.setProperty('--energy', voiceEnergy[index].toFixed(2)));
    previousIndicators = time;
  }
  if (ctx) {
    if (ctx.currentTime !== lastAudioTime) { lastAudioTime = ctx.currentTime; lastAudioAdvance = time; }
    if (playing && time - lastAudioAdvance > 3000 && lastAudioAdvance > 0) {
      showError('Предпросмотр приостановил аудио. Открой index.html в отдельной вкладке браузера и нажми PLAY.');
      stopAudio();
      return;
    }
    // A single played note also releases its context after its tail, without hidden background work.
    if (!playing && activeNotes.size === 0 && time - lastInteraction > 5500) { stopAudio(); return; }
  }
  if (playing || activeNotes.size || visualEvents.length || growing || animated || sounding) wakeFrame();
}

function wakeFrame() {
  if (!frameId && !document.hidden) frameId = requestAnimationFrame(frame);
}

addEventListener('resize', resize);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopAudio();
    cancelAnimationFrame(frameId);
    frameId = 0;
  } else {
    sceneDirty = true;
    wakeFrame();
  }
});
document.addEventListener('input', wakeFrame);
document.addEventListener('click', wakeFrame);
renderSequence();
renderPhase();
resize();
seedGarden();
