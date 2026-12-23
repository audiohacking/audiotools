# AudioTools

Local audio tools for AI audio hackers. 100% local, no cloud.

Launch from [audiohacking.github.io/audiotools](https://audiohacking.github.io/audiotools/)

<img width="600"  alt="image" src="https://github.com/user-attachments/assets/3a9eb68e-8ee7-4e7b-8afc-7187d2e42379" />


- **Detect** check a file for AI signals, tags, and generator watermarks.
- **Strip** remove tags and watermarks. Accept audio files and ZIP stems.
- **Anonymize** change pitch, tempo and beyond to twist cover fingerprints.
- **Split** separates drums, bass, other, and vocals with Demucs
- **Pitch** shifts audio files.
- **YT** downloads audio or video from a YouTube link.

Drop MP3, WAV, FLAC, M4A up to 250 MB.

## Runtime

- Decode, detection, DSP run in the browser
- User audio is never uploaded anywhere 
- Fakeprint and Genuinote models included
- Demucs HT weights ~300MiB download *once* from HF
- Works offline as PWA after the first usage
- 100% Local. Your GPU might go *choof-choof*

## Technique scope

**Detect.** Vocoder fakeprint on a 16 kHz resample, 8192-point FFT, flag at 0.5, first 300 s. Genuinote ONNX at 32 kHz, needs 10 s, returns likely AI, possible AI, or likely human. Also lists container tags and generator name markers.

**Strip.** Drops tags and rewrites samples with the public NaSuno chain: carrier, stride, stego, and neural erase; spectral, phase, stats, and hash scatter; room, texture, bandwidth, and dynamics. Presets are Off, Low profile, Standard, Deep clean, and Full scrub. Output is WAV. ZIP stems run one at a time. Detect can run before and after.

**Anonymize.** Pitch, tempo, sample rate, reverb, notch and tilt EQ, mix and mid/side jitter, peak smear, sub inject, pad, normalize, and optional MP3 round-trip. Presets: subtle, moderate, aggressive, instrumental, speed-up. Hard instrumental split and vocal-stem lyric mangle use Demucs. Output is WAV.

**Split.** HT-Demucs at 44.1 kHz. Four stems, or vocals plus instrumental. WAV out.

**Pitch.** −12 to +12 semitones in 0.5 steps. Duration stays put. WAV out.

**YT.** Audio or video, with the qualities the instance returns. Other tabs can load the fetched audio as the working file.
