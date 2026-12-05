"""Offline speaker-filter experiment for compare-dictation.mjs (16 kHz PCM WAV)."""
import argparse
import json
from pathlib import Path
from time import perf_counter
import wave

import numpy as np
import sherpa_onnx

RATE = 16000


def read_wav(file):
    with wave.open(str(file), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 1, 2):
            raise ValueError(f"{file}: expected 16 kHz mono 16-bit PCM WAV")
        return np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768


def write_wav(file, samples):
    with wave.open(str(file), "wb") as wav:
        wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        wav.writeframes(np.rint(np.clip(samples * 32768, -32768, 32767)).astype("<i2").tobytes())


def matching_spans(samples, extractor, enrollment, vad_model, threshold):
    config = sherpa_onnx.VadModelConfig()
    config.sample_rate = RATE
    config.silero_vad.model = str(vad_model)
    config.silero_vad.min_speech_duration = 0.1
    config.silero_vad.min_silence_duration = 0.22
    detector = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=60)
    window = config.silero_vad.window_size
    spans, scores = [], []

    def drain():
        while not detector.empty():
            segment = detector.front
            start = segment.start
            audio = np.asarray(segment.samples, dtype=np.float32)
            detector.pop()
            voice = embed(extractor, audio) if len(audio) >= RATE // 2 else None
            if voice is None:
                continue
            score = float(voice @ enrollment)
            scores.append(score)
            if score >= threshold:
                padding = RATE * 15 // 100
                left, right = max(0, start - padding), min(len(samples), start + len(audio) + padding)
                if spans and left <= spans[-1][1]:
                    spans[-1] = (spans[-1][0], max(right, spans[-1][1]))
                else:
                    spans.append((left, right))

    for start in range(0, len(samples), window):
        chunk = samples[start:start + window]
        detector.accept_waveform(np.pad(chunk, (0, window - len(chunk))) if len(chunk) < window else chunk)
        drain()
    detector.flush()
    drain()
    return spans, scores


def embed(extractor, samples):
    stream = extractor.create_stream()
    stream.accept_waveform(RATE, samples)
    stream.input_finished()
    if not extractor.is_ready(stream):
        return None
    data = np.asarray(extractor.compute(stream), dtype=np.float32)
    norm = np.linalg.norm(data)
    return data / norm if norm > 0 else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("method", choices=("verify", "voxlock"))
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding="utf-8"))

    def asset(key):
        file = args.config.resolve().parent / config[key]
        if not file.is_file():
            raise ValueError(f"Missing {key}: {file}")
        return file

    threshold = float(config.get("threshold", 0.5))
    if not 0 < threshold <= 1:
        raise ValueError("threshold must be between zero and one")
    sample_file = asset("voiceSample")
    sample = read_wav(sample_file)
    if len(sample) < 3 * RATE:
        raise ValueError("Use a reference WAV with at least three seconds of your voice")
    samples = read_wav(args.input)
    started = perf_counter()
    extractor = sherpa_onnx.SpeakerEmbeddingExtractor(sherpa_onnx.SpeakerEmbeddingExtractorConfig(
        model=str(asset("speakerModel")), num_threads=1, provider="cpu",
    ))
    enrollment = embed(extractor, sample)
    if enrollment is None:
        raise ValueError("Could not compute an embedding for the voice sample")
    if args.method == "voxlock" and len(samples):
        settings = sherpa_onnx.OfflineSpeechDenoiserConfig(model=sherpa_onnx.OfflineSpeechDenoiserModelConfig(
            voxlock=sherpa_onnx.OfflineSpeechDenoiserVoxLockModelConfig(
                enroll_model=str(asset("voxlockEnrollModel")), chunk_model=str(asset("voxlockChunkModel")),
                voice_sample=str(sample_file),
            ),
            num_threads=1, provider="cpu",
        ))
        if not settings.validate():
            raise ValueError("Invalid VoxLock model configuration")
        denoised = sherpa_onnx.OfflineSpeechDenoiser(settings)(samples, RATE)
        if denoised.sample_rate != RATE:
            raise ValueError("Unexpected VoxLock output sample rate")
        samples = np.asarray(denoised.samples, dtype=np.float32)
    spans, scores = matching_spans(samples, extractor, enrollment, asset("vadModel"), threshold)
    if spans:
        if args.method == "verify":
            # Preserve time and pauses so downstream timestamps can still be compared.
            kept = np.zeros_like(samples)
            for start, end in spans:
                kept[start:end] = samples[start:end]
            samples = kept
        write_wav(args.output, samples)
    print(json.dumps({
        "confirmed": bool(spans),
        "matchedSeconds": sum(end - start for start, end in spans) / RATE,
        "maxSimilarity": max(scores, default=None),
        "filterMs": round((perf_counter() - started) * 1000),
    }))


if __name__ == "__main__":
    main()
