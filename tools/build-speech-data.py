"""Builds assets/data/speech.tsv and speech-voices.bin from the Kokoro package for sherpa-onnx.

Usage: python tools/build-speech-data.py <folder of kokoro-int8-multi-lang-v1_0>
"""
import re
import sys
from pathlib import Path

source = Path(sys.argv[1])
target = Path(__file__).parent.parent / "assets/data"

# Speaker numbers of af_heart and bf_emma. A style is one row of 256 floats per input length.
VOICES, LENGTHS, STYLE_BYTES = (3, 21), 128, 256 * 4
voices = (source / "voices.bin").read_bytes()
speaker = 510 * STYLE_BYTES
(target / "speech-voices.bin").write_bytes(
    b"".join(voices[v * speaker : v * speaker + LENGTHS * STYLE_BYTES] for v in VOICES)
)


def lexicon(name):
    words = {}
    for line in (source / name).read_text(encoding="utf8").splitlines():
        word, *sounds = line.split(" ")
        if re.fullmatch(r"[a-z]+(?:['-][a-z]+)*", word) and sounds:
            words.setdefault(word, "".join(sounds))
    return words


us, gb = lexicon("lexicon-us-en.txt"), lexicon("lexicon-gb-en.txt")
# Sorted by bytes for a binary search. "=" stands for the same sounds as in American English.
lines = []
for word in sorted(us.keys() | gb.keys(), key=str.encode):
    a, b = us.get(word, ""), gb.get(word, "")
    lines.append(f"{word}\t{a}\t{'=' if a and a == b else b}\n")
(target / "speech.tsv").write_text("".join(lines), encoding="utf8", newline="\n")
print(len(lines), "words")
