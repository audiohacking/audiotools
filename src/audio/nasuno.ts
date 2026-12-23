import {
  defaultNasunoSettings,
  type NasunoParams,
  type NasunoRawOverrides,
  type NasunoSettings,
} from "./nasuno-controls";

export type { NasunoParams };

export interface NasunoAudio {
  channels: Float32Array[];
  sampleRate: number;
}

function ownedSamples(length: number): Float32Array<ArrayBuffer> {
  return new Float32Array(new ArrayBuffer(length * 4));
}

export function makeStatCurve(amount = 0.4, n = 2048): Float32Array<ArrayBuffer> {
  const curve = ownedSamples(n);
  const k = Math.max(0, Math.min(1, amount));
  const normFactor = 1 + 0.25 * k;
  for (let i = 0; i < n; i += 1) {
    const x = (i * 2) / n - 1;
    curve[i] = (x / (1 + 0.25 * k * Math.abs(x))) * normFactor;
  }
  return curve;
}

export function makeTextureCurve(amount = 0.35, n = 2048): Float32Array<ArrayBuffer> {
  const curve = ownedSamples(n);
  const drive = 1 + amount * 1.5;
  for (let i = 0; i < n; i += 1) {
    const x = (i * 2) / n - 1;
    const driven = x * drive;
    curve[i] = Math.tanh(driven) * (1 - 0.05 * amount * (x * x));
  }
  return curve;
}

export function clampHz(hz: number, sampleRate: number): number {
  const ceiling = sampleRate * 0.45;
  return Math.max(20, Math.min(hz, ceiling));
}

export function nasunoStageLines(settings: NasunoSettings, sampleRate: number): string[] {
  if (settings.bypass) {
    return [
      "Bypass is on. The signal chain is skipped and the decoded samples are rewritten only to drop tags.",
      "Public NaSuno studio chain, stored in this app. The unpublished NaSuno-core engine is outside this app.",
    ];
  }
  const params = settings.params;
  const raw = settings.raw;
  const stride = params.strideRemove / 100;
  const stego = params.stegoStrip / 100;
  const carrier = params.carrierErase / 100;
  const neural = params.neuralScrub / 100;
  const blend = params.spectralBlend / 100;
  const phase = params.phaseScatter / 100;
  const hash = params.hashBreak / 100;
  const room = params.roomInject / 100;
  const dyn = params.dynamicsNatural / 100;
  const gate = Math.max(1, Math.min(5, params.qualityGate));
  const hz = (value: number) => `${Math.round(clampHz(value, sampleRate))} Hz`;
  return [
    `Stride cuts ${hz(172.3)} at ${(-10 * stride).toFixed(2)} dB and ${hz(344.6)} at ${(-7 * stride).toFixed(2)} dB`,
    `Stego cut ${hz(3800)} at ${(-8 * stego).toFixed(2)} dB`,
    `Carrier notches ${hz(15500)}, ${hz(17500)}, ${hz(19500)} with Q ${((28 - 25.5 * carrier)).toFixed(1)}, ${((24 - 21.5 * carrier)).toFixed(1)}, ${((20 - 18 * carrier)).toFixed(1)}`,
    `Neural high shelf ${hz(19000 - 8000 * neural)} at ${(-12 * neural).toFixed(2)} dB`,
    `Spectral blend ${hz(4200)} at ${(-6 * blend).toFixed(2)} dB and ${hz(7600)} at ${(-7 * blend).toFixed(2)} dB`,
    `Phase scatter all-pass ${hz(850)}, ${hz(2400)}, ${hz(6800)} with Q ${(0.5 + 7.5 * phase).toFixed(2)}, ${(0.8 + 8 * phase).toFixed(2)}, ${(1 + 8.5 * phase).toFixed(2)}`,
    `Stat normalize amount ${params.statNormalize}`,
    `Hash delay ${(0.0001 + 0.0017 * hash).toFixed(5)} s`,
    `Room returns at 16 ms and 31 ms, mix ${(0.25 * room).toFixed(3)}`,
    `Texture inject amount ${params.textureInject}`,
    `Air shelf ${hz(12000)} at ${params.bandwidthHeal.toFixed(2)} dB`,
    `Dynamics threshold ${(-6 - 18 * dyn).toFixed(1)} dB, ratio ${(1.5 + 2.5 * dyn).toFixed(2)}`,
    `Limiter ceiling ${(-0.2 - 0.45 * gate).toFixed(2)} dB`,
    ...rawOverrideLines(raw),
    "Public NaSuno studio chain, stored in this app. The unpublished NaSuno-core engine is outside this app.",
    "Fakeprint scores the 1–8 kHz band of a 16 kHz copy. Ultrasonic notches sit at 15.5, 17.5, and 19.5 kHz.",
    "Spectral blend cuts at 4.2 kHz and 7.6 kHz fall inside that fakeprint band.",
    "Genuinote scores the waveform, so any stage in this chain can move its score.",
    "Before and after detection is the check for whether each score still flags the file.",
  ];
}

function rawOverrideLines(raw: NasunoRawOverrides): string[] {
  return Object.entries(raw).map(([key, value]) => `Advanced override ${key} = ${value}`);
}

function copyChannels(channels: Float32Array[]): Float32Array[] {
  return channels.map((channel) => {
    const owned = ownedSamples(channel.length);
    owned.set(channel);
    return owned;
  });
}

export async function processNasuno(
  channels: Float32Array[],
  sampleRate: number,
  settings: NasunoSettings = defaultNasunoSettings(),
): Promise<NasunoAudio> {
  if (channels.length === 0 || channels[0].length === 0) {
    throw new Error("The decoded source contains no audio frames.");
  }
  if (settings.bypass) {
    return { channels: copyChannels(channels), sampleRate };
  }
  if (typeof OfflineAudioContext === "undefined") {
    throw new Error("This browser cannot run the NaSuno signal chain.");
  }

  const params = settings.params;
  const raw = settings.raw;
  const frames = channels[0].length;
  const offline = new OfflineAudioContext(channels.length, frames, sampleRate);
  const buffer = offline.createBuffer(channels.length, frames, sampleRate);
  for (let index = 0; index < channels.length; index += 1) {
    const owned = ownedSamples(frames);
    owned.set(channels[index]);
    buffer.copyToChannel(owned, index);
  }

  const source = offline.createBufferSource();
  source.buffer = buffer;
  const hz = (value: number) => clampHz(value, sampleRate);

  const stride = params.strideRemove / 100;
  const s1 = offline.createBiquadFilter();
  s1.type = "peaking";
  s1.frequency.value = hz(172.3);
  s1.Q.value = 6;
  s1.gain.value = -10 * stride;

  const s2 = offline.createBiquadFilter();
  s2.type = "peaking";
  s2.frequency.value = hz(344.6);
  s2.Q.value = 7;
  s2.gain.value = -7 * stride;

  const stego = params.stegoStrip / 100;
  const stegoComb = offline.createBiquadFilter();
  stegoComb.type = "peaking";
  stegoComb.frequency.value = hz(3800);
  stegoComb.Q.value = 3;
  stegoComb.gain.value = -8 * stego;

  const carrier = params.carrierErase / 100;
  const n1 = offline.createBiquadFilter();
  n1.type = "notch";
  n1.frequency.value = hz(15500);
  n1.Q.value = 28 - 25.5 * carrier;

  const n2 = offline.createBiquadFilter();
  n2.type = "notch";
  n2.frequency.value = hz(17500);
  n2.Q.value = 24 - 21.5 * carrier;

  const n3 = offline.createBiquadFilter();
  n3.type = "notch";
  n3.frequency.value = hz(19500);
  n3.Q.value = 20 - 18 * carrier;

  const neural = params.neuralScrub / 100;
  const neuralFilter = offline.createBiquadFilter();
  neuralFilter.type = "highshelf";
  neuralFilter.frequency.value = hz(19000 - 8000 * neural);
  neuralFilter.gain.value = -12 * neural;

  const blend = params.spectralBlend / 100;
  const b1 = offline.createBiquadFilter();
  b1.type = "peaking";
  b1.frequency.value = hz(4200);
  b1.Q.value = 2;
  b1.gain.value = -6 * blend;

  const b2 = offline.createBiquadFilter();
  b2.type = "peaking";
  b2.frequency.value = hz(7600);
  b2.Q.value = 2.5;
  b2.gain.value = -7 * blend;

  const phase = params.phaseScatter / 100;
  const ap1 = offline.createBiquadFilter();
  ap1.type = "allpass";
  ap1.frequency.value = hz(850);
  ap1.Q.value = 0.5 + 7.5 * phase;

  const ap2 = offline.createBiquadFilter();
  ap2.type = "allpass";
  ap2.frequency.value = hz(2400);
  ap2.Q.value = 0.8 + 8 * phase;

  const ap3 = offline.createBiquadFilter();
  ap3.type = "allpass";
  ap3.frequency.value = hz(6800);
  ap3.Q.value = 1 + 8.5 * phase;

  const statShaper = offline.createWaveShaper();
  statShaper.curve = makeStatCurve(params.statNormalize / 100);

  const hash = params.hashBreak / 100;
  const hashDelay = offline.createDelay(0.05);
  hashDelay.delayTime.value = 0.0001 + 0.0017 * hash;

  const room = params.roomInject / 100;
  const roomSend = offline.createGain();
  roomSend.gain.value = 1;
  const roomDelay1 = offline.createDelay(0.1);
  roomDelay1.delayTime.value = 0.016;
  const roomDelay2 = offline.createDelay(0.1);
  roomDelay2.delayTime.value = 0.031;
  const roomFilter = offline.createBiquadFilter();
  roomFilter.type = "lowpass";
  roomFilter.frequency.value = hz(4200);
  const roomReturn = offline.createGain();
  roomReturn.gain.value = 0.25 * room;
  const roomMixBus = offline.createGain();
  roomMixBus.gain.value = 1;

  const textureShaper = offline.createWaveShaper();
  textureShaper.curve = makeTextureCurve(params.textureInject / 100);

  const shelf = offline.createBiquadFilter();
  shelf.type = "highshelf";
  shelf.frequency.value = hz(12000);
  shelf.gain.value = params.bandwidthHeal;

  const dyn = params.dynamicsNatural / 100;
  const dynComp = offline.createDynamicsCompressor();
  dynComp.threshold.value = -6 - 18 * dyn;
  dynComp.ratio.value = 1.5 + 2.5 * dyn;
  dynComp.attack.value = 0.025;
  dynComp.release.value = 0.14;

  const gate = Math.max(1, Math.min(5, params.qualityGate));
  const limiter = offline.createDynamicsCompressor();
  limiter.threshold.value = -0.2 - 0.45 * gate;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.05;

  const outGain = offline.createGain();
  outGain.gain.value = 10 ** ((params.outputGain * 1.2) / 20);

  let hashDepth: number | null = null;
  let hashRate = 0.415;
  if (raw["classical.carrier_notch_q"] != null) {
    const q = Math.max(2, Math.min(65, raw["classical.carrier_notch_q"] * 0.5));
    n1.Q.value = q;
    n2.Q.value = q * 0.85;
    n3.Q.value = q * 0.7;
  }
  if (raw["upsampler.max_cut_db"] != null) {
    const cut = Math.min(10, raw["upsampler.max_cut_db"]);
    s1.gain.value = -cut;
    s2.gain.value = -cut * 0.7;
  }
  if (raw["classical.max_echo_cut_db"] != null) {
    stegoComb.gain.value = -Math.min(8, raw["classical.max_echo_cut_db"] * 0.45);
  }
  if (raw["neural_residual.high_freq_damping"] != null) {
    neuralFilter.gain.value = -Math.min(12, raw["neural_residual.high_freq_damping"] * 15);
  }
  if (raw["mel_domain.blend_ratio_max"] != null) {
    const cut = -Math.min(6, raw["mel_domain.blend_ratio_max"] * 8);
    b1.gain.value = cut;
    b2.gain.value = cut * 0.9;
  }
  if (raw["phase_decorrelate.steady_state_dispersion_max"] != null) {
    const q = 0.5 + raw["phase_decorrelate.steady_state_dispersion_max"] * 12;
    ap1.Q.value = q;
    ap2.Q.value = q * 1.2;
    ap3.Q.value = q * 1.4;
  }
  if (raw["distribution_noise_level"] != null) {
    statShaper.curve = makeStatCurve(Math.min(1, raw["distribution_noise_level"] * 100));
  }
  if (raw["hash_disrupt.base_cents"] != null) {
    hashDepth = Math.max(0.0001, Math.min(0.0018, (raw["hash_disrupt.base_cents"] / 100) * 0.018));
  }
  if (raw["hash_disrupt.wow_rate_hz"] != null) {
    hashRate = Math.min(0.8, raw["hash_disrupt.wow_rate_hz"]);
    hashDepth ??= 0.00061;
  }
  if (raw["environment.early_reflection_level"] != null) {
    roomReturn.gain.value = Math.min(0.25, raw["environment.early_reflection_level"]);
  }
  if (raw["harmonic_distortion_amount"] != null) {
    textureShaper.curve = makeTextureCurve(Math.min(1, raw["harmonic_distortion_amount"] * 100));
  }
  if (raw["mastering.air_gain_db_max"] != null) {
    shelf.gain.value = raw["mastering.air_gain_db_max"];
  }
  if (raw["dynamics.compressor_threshold_db"] != null) {
    dynComp.threshold.value = Math.max(-24, raw["dynamics.compressor_threshold_db"]);
  }
  if (raw["dynamics.compressor_ratio"] != null) {
    dynComp.ratio.value = Math.min(4, raw["dynamics.compressor_ratio"]);
  }
  if (raw["firewall.brickwall_ceiling_db"] != null) {
    limiter.threshold.value = raw["firewall.brickwall_ceiling_db"];
  }
  if (hashDepth != null) {
    hashDelay.delayTime.value = Math.max(hashDelay.delayTime.value, hashDepth + 0.0001);
    const lfo = offline.createOscillator();
    lfo.frequency.value = hashRate;
    const lfoGain = offline.createGain();
    lfoGain.gain.value = hashDepth;
    lfo.connect(lfoGain);
    lfoGain.connect(hashDelay.delayTime);
    lfo.start(0);
  }

  source.connect(s1);
  s1.connect(s2);
  s2.connect(stegoComb);
  stegoComb.connect(n1);
  n1.connect(n2);
  n2.connect(n3);
  n3.connect(neuralFilter);
  neuralFilter.connect(b1);
  b1.connect(b2);
  b2.connect(ap1);
  ap1.connect(ap2);
  ap2.connect(ap3);
  ap3.connect(statShaper);
  statShaper.connect(hashDelay);
  hashDelay.connect(roomMixBus);
  hashDelay.connect(roomSend);
  roomSend.connect(roomDelay1);
  roomDelay1.connect(roomDelay2);
  roomDelay2.connect(roomFilter);
  roomFilter.connect(roomReturn);
  roomReturn.connect(roomMixBus);
  roomMixBus.connect(textureShaper);
  textureShaper.connect(shelf);
  shelf.connect(dynComp);
  dynComp.connect(limiter);
  limiter.connect(outGain);
  outGain.connect(offline.destination);

  source.start(0);
  const rendered = await offline.startRendering();
  return {
    channels: Array.from({ length: rendered.numberOfChannels }, (_, index) => new Float32Array(rendered.getChannelData(index))),
    sampleRate: rendered.sampleRate,
  };
}
