export interface NasunoParams {
  carrierErase: number;
  strideRemove: number;
  stegoStrip: number;
  neuralScrub: number;
  spectralBlend: number;
  phaseScatter: number;
  statNormalize: number;
  hashBreak: number;
  roomInject: number;
  textureInject: number;
  bandwidthHeal: number;
  dynamicsNatural: number;
  qualityGate: number;
  outputGain: number;
}

/** Defaults from the public NaSuno studio export. */
export const NASUNO_DEFAULTS: NasunoParams = {
  carrierErase: 50,
  strideRemove: 35,
  stegoStrip: 45,
  neuralScrub: 45,
  spectralBlend: 40,
  phaseScatter: 40,
  statNormalize: 40,
  hashBreak: 30,
  roomInject: 35,
  textureInject: 35,
  bandwidthHeal: 0.25,
  dynamicsNatural: 40,
  qualityGate: 3,
  outputGain: 0,
};

export type NasunoPresetId = "off" | "lowProfile" | "standardEvasion" | "deepClean" | "fullScrub" | "custom";

export interface NasunoKnob {
  key: keyof NasunoParams;
  label: string;
  group: string;
  min: number;
  max: number;
  step: number;
  unit: string;
}

export interface NasunoRawControl {
  key: NasunoRawKey;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
}

export type NasunoRawKey =
  | "classical.carrier_notch_q"
  | "upsampler.max_cut_db"
  | "classical.max_echo_cut_db"
  | "neural_residual.high_freq_damping"
  | "mel_domain.blend_ratio_max"
  | "phase_decorrelate.steady_state_dispersion_max"
  | "distribution_noise_level"
  | "hash_disrupt.base_cents"
  | "hash_disrupt.wow_rate_hz"
  | "environment.early_reflection_level"
  | "harmonic_distortion_amount"
  | "mastering.air_gain_db_max"
  | "dynamics.compressor_threshold_db"
  | "dynamics.compressor_ratio"
  | "firewall.brickwall_ceiling_db";

export type NasunoRawOverrides = Partial<Record<NasunoRawKey, number>>;

export interface NasunoSettings {
  preset: NasunoPresetId;
  bypass: boolean;
  params: NasunoParams;
  raw: NasunoRawOverrides;
}

export const NASUNO_KNOBS: NasunoKnob[] = [
  { key: "carrierErase", label: "Carrier erase", group: "Watermark erase", min: 0, max: 100, step: 1, unit: "%" },
  { key: "strideRemove", label: "Stride remove", group: "Watermark erase", min: 0, max: 100, step: 1, unit: "%" },
  { key: "stegoStrip", label: "Stego strip", group: "Watermark erase", min: 0, max: 100, step: 1, unit: "%" },
  { key: "neuralScrub", label: "Neural scrub", group: "Watermark erase", min: 0, max: 100, step: 1, unit: "%" },
  { key: "spectralBlend", label: "Spectral blend", group: "Fingerprint scatter", min: 0, max: 100, step: 1, unit: "%" },
  { key: "phaseScatter", label: "Phase scatter", group: "Fingerprint scatter", min: 0, max: 100, step: 1, unit: "%" },
  { key: "statNormalize", label: "Stat normalize", group: "Fingerprint scatter", min: 0, max: 100, step: 1, unit: "%" },
  { key: "hashBreak", label: "Hash break", group: "Fingerprint scatter", min: 0, max: 100, step: 1, unit: "%" },
  { key: "roomInject", label: "Room inject", group: "Naturalization", min: 0, max: 100, step: 1, unit: "%" },
  { key: "textureInject", label: "Texture inject", group: "Naturalization", min: 0, max: 100, step: 1, unit: "%" },
  { key: "bandwidthHeal", label: "Bandwidth heal", group: "Naturalization", min: -6, max: 6, step: 0.25, unit: "dB" },
  { key: "dynamicsNatural", label: "Dynamics", group: "Mastering and quality", min: 0, max: 100, step: 1, unit: "%" },
  { key: "qualityGate", label: "Quality gate", group: "Mastering and quality", min: 1, max: 6, step: 0.1, unit: "" },
  { key: "outputGain", label: "Output", group: "Mastering and quality", min: -12, max: 6, step: 0.5, unit: "dB" },
];

/** Raw keys that the public NaSuno dsp.js maps onto the Web Audio chain. */
export const NASUNO_RAW_CONTROLS: NasunoRawControl[] = [
  { key: "classical.carrier_notch_q", label: "Carrier notch Q", min: 5, max: 80, step: 1, unit: "Q" },
  { key: "upsampler.max_cut_db", label: "Comb max cut", min: 1, max: 18, step: 0.5, unit: "dB" },
  { key: "classical.max_echo_cut_db", label: "Max echo cut", min: 2, max: 24, step: 0.5, unit: "dB" },
  { key: "neural_residual.high_freq_damping", label: "High-frequency damping", min: 0, max: 0.8, step: 0.01, unit: "" },
  { key: "mel_domain.blend_ratio_max", label: "Mel blend ratio", min: 0.05, max: 0.7, step: 0.05, unit: "" },
  { key: "phase_decorrelate.steady_state_dispersion_max", label: "Phase dispersion", min: 0.02, max: 0.35, step: 0.01, unit: "rad" },
  { key: "distribution_noise_level", label: "Distribution noise", min: 0.000001, max: 0.001, step: 0.00001, unit: "" },
  { key: "hash_disrupt.base_cents", label: "Hash wow base", min: 0.1, max: 10, step: 0.1, unit: "cents" },
  { key: "hash_disrupt.wow_rate_hz", label: "Hash wow rate", min: 0.25, max: 0.8, step: 0.01, unit: "Hz" },
  { key: "environment.early_reflection_level", label: "Early reflection", min: 0, max: 0.25, step: 0.01, unit: "" },
  { key: "harmonic_distortion_amount", label: "Harmonic distortion", min: 0.0005, max: 0.05, step: 0.0005, unit: "" },
  { key: "mastering.air_gain_db_max", label: "Air band gain", min: 0.05, max: 3, step: 0.05, unit: "dB" },
  { key: "dynamics.compressor_threshold_db", label: "Compressor threshold", min: -24, max: -6, step: 0.5, unit: "dB" },
  { key: "dynamics.compressor_ratio", label: "Compressor ratio", min: 1.5, max: 4, step: 0.1, unit: "" },
  { key: "firewall.brickwall_ceiling_db", label: "Limiter ceiling", min: -6, max: 0, step: 0.05, unit: "dB" },
];

export const NASUNO_PRESETS: Record<Exclude<NasunoPresetId, "custom">, { name: string; bypass: boolean; params: NasunoParams }> = {
  off: {
    name: "Off",
    bypass: true,
    params: {
      carrierErase: 0,
      strideRemove: 0,
      stegoStrip: 0,
      neuralScrub: 0,
      spectralBlend: 0,
      phaseScatter: 0,
      statNormalize: 0,
      hashBreak: 0,
      roomInject: 0,
      textureInject: 0,
      bandwidthHeal: 0,
      dynamicsNatural: 0,
      qualityGate: 1,
      outputGain: 0,
    },
  },
  lowProfile: {
    name: "Low profile",
    bypass: false,
    params: {
      carrierErase: 20,
      strideRemove: 15,
      stegoStrip: 20,
      neuralScrub: 20,
      spectralBlend: 25,
      phaseScatter: 15,
      statNormalize: 20,
      hashBreak: 12,
      roomInject: 15,
      textureInject: 15,
      bandwidthHeal: 0.5,
      dynamicsNatural: 20,
      qualityGate: 2,
      outputGain: 0,
    },
  },
  standardEvasion: {
    name: "Standard",
    bypass: false,
    params: { ...NASUNO_DEFAULTS },
  },
  deepClean: {
    name: "Deep clean",
    bypass: false,
    params: {
      carrierErase: 75,
      strideRemove: 55,
      stegoStrip: 65,
      neuralScrub: 65,
      spectralBlend: 60,
      phaseScatter: 55,
      statNormalize: 55,
      hashBreak: 60,
      roomInject: 55,
      textureInject: 50,
      bandwidthHeal: 0,
      dynamicsNatural: 60,
      qualityGate: 3.8,
      outputGain: 0,
    },
  },
  fullScrub: {
    name: "Full scrub",
    bypass: false,
    params: {
      carrierErase: 95,
      strideRemove: 80,
      stegoStrip: 85,
      neuralScrub: 80,
      spectralBlend: 80,
      phaseScatter: 75,
      statNormalize: 75,
      hashBreak: 85,
      roomInject: 75,
      textureInject: 70,
      bandwidthHeal: -0.5,
      dynamicsNatural: 80,
      qualityGate: 4.5,
      outputGain: 0,
    },
  },
};

export function defaultNasunoSettings(): NasunoSettings {
  return {
    preset: "standardEvasion",
    bypass: false,
    params: { ...NASUNO_DEFAULTS },
    raw: {},
  };
}

export function clampNasunoParams(input: Partial<NasunoParams> = {}): NasunoParams {
  const next = { ...NASUNO_DEFAULTS, ...input };
  for (const knob of NASUNO_KNOBS) {
    const value = Number(next[knob.key]);
    next[knob.key] = Number.isFinite(value) ? Math.min(knob.max, Math.max(knob.min, value)) : NASUNO_DEFAULTS[knob.key];
  }
  return next;
}

export function clampNasunoRaw(input: NasunoRawOverrides = {}): NasunoRawOverrides {
  const next: NasunoRawOverrides = {};
  for (const control of NASUNO_RAW_CONTROLS) {
    const value = input[control.key];
    if (value == null || !Number.isFinite(value)) continue;
    next[control.key] = Math.min(control.max, Math.max(control.min, value));
  }
  return next;
}

export function nasunoSettingsFromPreset(preset: Exclude<NasunoPresetId, "custom">): NasunoSettings {
  const chosen = NASUNO_PRESETS[preset];
  return {
    preset,
    bypass: chosen.bypass,
    params: { ...chosen.params },
    raw: {},
  };
}

export function resolveNasunoSettings(input: {
  preset?: NasunoPresetId;
  bypass?: boolean;
  params?: Partial<NasunoParams>;
  raw?: NasunoRawOverrides;
} = {}): NasunoSettings {
  if (input.preset && input.preset !== "custom" && input.params == null && input.raw == null && input.bypass == null) {
    return nasunoSettingsFromPreset(input.preset);
  }
  const preset = input.preset ?? "custom";
  const base = preset !== "custom" ? nasunoSettingsFromPreset(preset) : defaultNasunoSettings();
  return {
    preset,
    bypass: input.bypass ?? base.bypass,
    params: clampNasunoParams(input.params ?? base.params),
    raw: clampNasunoRaw(input.raw ?? base.raw),
  };
}
