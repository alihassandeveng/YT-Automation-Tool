"""Recorded speech -> script.txt + word_timings.json (instead of step 1's
computer voice). Used by the "speaker" format: you supply the audio.

    python step0_transcribe.py es/my-talk                  # large-v3-turbo
    python step0_transcribe.py es/my-talk --model small    # faster, less exact

Reads projects/<lang>/<name>/audio.mp3 and never changes it. Runs Whisper on
this machine (faster-whisper, no API key); the model downloads on first use.

word_timings.json has the same shape edge-tts gives step 1 -- text without
punctuation, start, end -- plus "raw", the word as written (with ¿ , . ?),
which the speaker captions show.

Whisper can mishear. To correct a word, edit "raw" and "text" in
word_timings.json, then run step 1 with --captions-only and render again.
"""

import argparse
import re
import subprocess
import sys
from pathlib import Path

import progress
from common import SENTENCE_END_CHARS, TRAILING_QUOTE_CHARS, save_json

PROJECTS_DIR = Path(__file__).resolve().parent.parent / "projects"
DEFAULT_MODEL = "large-v3-turbo"
MAX_WORD_SECONDS = 1.6  # Whisper sometimes stretches a word over the pause after it
# Credits Whisper learned from subtitle files and invents over silence/music.
INVENTED = re.compile(r"amara\.org|subt[ií]tulos (?:realizados|creados|por)|subtitles by|"
                      r"suscr[ií]bete al canal\W*$|gracias por ver el video\W*$", re.I)


def strip_punct(raw):
    return re.sub(r"^[^\w]+|[^\w%]+$", "", raw)


def clean_words(items):
    """[(raw, start, end)] -> word dicts: every one speakable, in order, not
    overlapping. Stray punctuation joins the word before it."""
    words = []
    for raw, start, end in items:
        raw = raw.strip()
        if not raw:
            continue
        text = strip_punct(raw)
        if not text:
            if words and all(c in ".,;:!?…" for c in raw):  # dashes, quotes etc. are dropped
                words[-1]["raw"] += raw
            continue
        start = max(float(start), words[-1]["end"] if words else 0.0)
        end = min(max(float(end), start + 0.05), start + MAX_WORD_SECONDS)
        words.append({"text": text, "start": round(start, 3), "end": round(end, 3), "raw": raw})
    return words


def ends_sentence(raw):
    core = raw.rstrip(TRAILING_QUOTE_CHARS)
    return bool(core) and core[-1] in SENTENCE_END_CHARS


def script_from_words(words, paragraph_gap=1.0):
    """The transcript as text: one sentence per line, a blank line at long pauses."""
    out = []
    for i, w in enumerate(words):
        out.append(w["raw"])
        if i + 1 == len(words):
            break
        if ends_sentence(w["raw"]):
            out.append("\n\n" if words[i + 1]["start"] - w["end"] >= paragraph_gap else "\n")
        else:
            out.append(" ")
    return "".join(out).strip() + "\n"


def load_samples(audio):
    """The recording as 16 kHz mono samples, decoded by ffmpeg. (Whisper's own
    decoder, PyAV, broke with a new release: open() lost 'metadata_errors'.)"""
    import numpy as np

    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(audio), "-map", "0:a:0", "-ac", "1", "-ar", "16000",
                        "-f", "s16le", "-"], capture_output=True)
    if r.returncode != 0 or not r.stdout:
        sys.exit(f"ffmpeg couldn't read {audio}: {r.stderr.decode(errors='replace')[-400:]}")
    return np.frombuffer(r.stdout, np.int16).astype(np.float32) / 32768.0


def transcribe(audio, lang, model_name):
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        sys.exit("Speech-to-text isn't installed. Run:  pip install -r tools/requirements-speech.txt")
    print(f"Loading speech-to-text model '{model_name}'...", flush=True)
    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    segments, info = model.transcribe(
        load_samples(audio), language=lang, word_timestamps=True, vad_filter=True,
        condition_on_previous_text=False,  # a slip can't repeat itself for minutes
    )
    items, last = [], 0.0
    for seg in segments:
        if INVENTED.search(seg.text or ""):
            print(f"  skipped (not speech): {seg.text.strip()[:80]}")
            continue
        items += [(w.word, w.start, w.end) for w in seg.words or []]
        progress.report("listen", seg.end, info.duration)
        if seg.end - last >= 60:
            last = seg.end
            print(f"  {seg.end / 60:.0f} of {info.duration / 60:.0f} min", flush=True)
    return clean_words(items)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("project", help="path under projects/, e.g. es/my-talk")
    ap.add_argument("--model", default=DEFAULT_MODEL, help=f"Whisper model (default {DEFAULT_MODEL})")
    ap.add_argument("--force", action="store_true", help="transcribe again even if it was done before")
    args = ap.parse_args()

    project_dir = PROJECTS_DIR / args.project
    audio = project_dir / "audio.mp3"
    timings = project_dir / "word_timings.json"
    if not audio.exists():
        sys.exit(f"No audio at {audio}")
    if timings.exists() and not args.force:
        print("word_timings.json is already there -- skipping (--force to redo).")
        return
    words = transcribe(audio, Path(args.project).parts[0], args.model)
    if len(words) < 5:
        sys.exit("Hardly any speech was found in this audio. Is it the right file?")
    (project_dir / "script.txt").write_text(script_from_words(words), encoding="utf-8")
    save_json(words, timings)
    print(f"  {len(words)} words over {words[-1]['end'] / 60:.1f} min -> script.txt, word_timings.json")


if __name__ == "__main__":
    main()
