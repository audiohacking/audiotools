//! In-memory Polez detect and sanitize for the browser.
//! Audio stays on the calling thread; there is no filesystem access.

use polez::audio::AudioBuffer;
use polez::config::{AdvancedFlags, FingerprintRemovalConfig};
use polez::detection::{MetadataScanner, PolezDetector, StatisticalAnalyzer, WatermarkDetector};
use polez::sanitization::pipeline::{SanitizationMode, SanitizationPipeline};
use serde::Serialize;
use std::cell::RefCell;
use wasm_bindgen::prelude::*;

thread_local! {
    static LAST_SANITIZE: RefCell<Option<String>> = const { RefCell::new(None) };
}

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[derive(Serialize)]
struct DetectReport {
    watermark: polez::detection::WatermarkResult,
    ai: polez::detection::PolezDetectionResult,
    statistical: polez::detection::StatisticalResult,
    metadata: polez::detection::MetadataScanResult,
}

#[derive(Serialize)]
struct SanitizeReport {
    channels: usize,
    sample_rate: u32,
    frames: usize,
    patterns_found: usize,
    patterns_suppressed: usize,
    quality_loss: f64,
    mode: String,
    paranoid: bool,
}

fn buffer_from_pcm(pcm: &[f32], channels: u32, sample_rate: u32) -> Result<AudioBuffer, String> {
    if channels == 0 || channels > 8 {
        return Err("Channel count must be between 1 and 8.".into());
    }
    if sample_rate == 0 {
        return Err("Sample rate is missing.".into());
    }
    if pcm.is_empty() || pcm.len() % channels as usize != 0 {
        return Err("PCM length does not match the channel count.".into());
    }
    Ok(AudioBuffer::from_interleaved(
        pcm,
        channels as usize,
        sample_rate,
    ))
}

fn fingerprint_defaults() -> FingerprintRemovalConfig {
    FingerprintRemovalConfig {
        statistical_normalization: true,
        temporal_randomization: true,
        phase_randomization: false,
        micro_timing_perturbation: true,
        human_imperfections: false,
    }
}

fn parse_mode(mode: &str) -> Result<SanitizationMode, String> {
    match mode {
        "fast" => Ok(SanitizationMode::Fast),
        "standard" => Ok(SanitizationMode::Standard),
        "preserving" => Ok(SanitizationMode::Preserving),
        "aggressive" => Ok(SanitizationMode::Aggressive),
        _ => Err("Unknown clean mode.".into()),
    }
}

/// Detect watermarks, statistical fingerprints, AI heuristics, and file markers.
#[wasm_bindgen]
pub fn detect(pcm: &[f32], channels: u32, sample_rate: u32, file_bytes: &[u8]) -> Result<String, JsValue> {
    let buffer = buffer_from_pcm(pcm, channels, sample_rate).map_err(|e| JsValue::from_str(&e))?;
    let report = DetectReport {
        watermark: WatermarkDetector::detect_all(&buffer),
        ai: PolezDetector::detect(&buffer),
        statistical: StatisticalAnalyzer::analyze(&buffer),
        metadata: MetadataScanner::scan_bytes(file_bytes),
    };
    serde_json::to_string(&report).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Clean PCM in place of the file pipeline. Returns interleaved samples.
/// Mode is one of: fast, standard, preserving, aggressive.
#[wasm_bindgen]
pub fn sanitize(
    pcm: &[f32],
    channels: u32,
    sample_rate: u32,
    mode: &str,
    paranoid: bool,
) -> Result<Vec<f32>, JsValue> {
    let mut buffer = buffer_from_pcm(pcm, channels, sample_rate).map_err(|e| JsValue::from_str(&e))?;
    let pipeline = SanitizationPipeline::new(
        parse_mode(mode).map_err(|e| JsValue::from_str(&e))?,
        paranoid,
        if paranoid { 2 } else { 0 },
        AdvancedFlags::default(),
        fingerprint_defaults(),
        None,
        Vec::new(),
        None,
        None,
    );
    let (patterns_found, patterns_suppressed, quality_loss) = pipeline
        .sanitize_buffer(&mut buffer)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let report = SanitizeReport {
        channels: buffer.num_channels(),
        sample_rate: buffer.sample_rate,
        frames: buffer.num_samples(),
        patterns_found,
        patterns_suppressed,
        quality_loss,
        mode: mode.to_string(),
        paranoid,
    };
    LAST_SANITIZE.with(|slot| {
        *slot.borrow_mut() = serde_json::to_string(&report).ok();
    });
    Ok(buffer.to_interleaved())
}

/// JSON summary from the most recent `sanitize` call.
#[wasm_bindgen]
pub fn last_sanitize_report() -> String {
    LAST_SANITIZE.with(|slot| slot.borrow().clone().unwrap_or_else(|| "{}".into()))
}
