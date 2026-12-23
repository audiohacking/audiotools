# AudioTools

Local audio tools for AI audio hackers. 100% local, no cloud.

Launch from [audiohacking.github.io/audiotools](https://audiohacking.github.io/audiotools/)

- **Detect** check a file for AI signals, tags, and generator watermarks.
- **Strip** remove tags and watermarks. Accept audio files and ZIP stems.
- **Anonymize** change pitch, tempo and beyond to twist cover fingerprints.
- **Split** separates drums, bass, other, and vocals with Demucs
- **Pitch** shifts audio files.
- **YT** downloads audio or video from a YouTube link.

Drop MP3, WAV, FLAC, M4A up to 250 MB.

## Runtime

Decode, detection, DSP, and WAV export run in the browser. User audio is never uploaded anywhere. Fakeprint and Genuinote models ship with the app. Demucs HT weights, about 302 MiB, download once from Hugging Face and stay in the browser cache. The installed app can reopen offline after that cache is filled. GitHub Pages only serves the static app.

## Technique scope

**Detect.** Vocoder fakeprint on a 16 kHz resample, 8192-point FFT, flag at 0.5, first 300 s. Genuinote ONNX at 32 kHz, needs 10 s, returns likely AI, possible AI, or likely human. Also lists container tags and generator name markers.

**Strip.** Drops tags and rewrites samples with the public NaSuno chain: carrier, stride, stego, and neural erase; spectral, phase, stats, and hash scatter; room, texture, bandwidth, and dynamics. Presets are Off, Low profile, Standard, Deep clean, and Full scrub. Output is WAV. ZIP stems run one at a time. Detect can run before and after.

**Anonymize.** Pitch, tempo, sample rate, reverb, notch and tilt EQ, mix and mid/side jitter, peak smear, sub inject, pad, normalize, and optional MP3 round-trip. Presets: subtle, moderate, aggressive, instrumental, speed-up. Hard instrumental split and vocal-stem lyric mangle use Demucs. Output is WAV.

**Split.** HT-Demucs at 44.1 kHz. Four stems, or vocals plus instrumental. WAV out.

**Pitch.** −12 to +12 semitones in 0.5 steps. Duration stays put. WAV out.

**YT.** Audio or video, with the qualities the instance returns. Other tabs can load the fetched audio as the working file.
