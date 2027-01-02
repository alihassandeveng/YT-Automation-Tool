"""python tools/test_voice.py -- the voice chosen on the dashboard (no network)."""
import contextlib
import io
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import step1_audio_and_captions as s1

WEB = (Path(__file__).resolve().parent.parent / "web/lib/voices.js").read_text(encoding="utf-8")
OFFERED = re.findall(r'id: "([^"]+)".*?sex: "(\w+)"', WEB)


class Voice(unittest.TestCase):
    def choose(self, lang, text):
        with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()):
            if text is not None: (Path(d) / "video.json").write_text(text, encoding="utf-8")
            return s1.chosen_voice(d, lang)

    def test_every_offered_voice_is_taken(self):
        self.assertEqual(len(OFFERED), 20)
        for v, _sex in OFFERED: self.assertEqual(self.choose(v[:2], json.dumps({"voice": v})), v)

    def test_none_or_wrong_means_the_usual_one(self):
        for lang, t in (("en", None), ("en", "{}"), ("en", '{"voice": "es-MX-DaliaNeural"}'), ("es", '{"voice": "--x"}'), ("ur", '{"voice": 3}')):
            self.assertIsNone(self.choose(lang, t))

    def test_a_womans_voice_is_replaced_by_a_womans(self):
        women = [v for v, sex in OFFERED if sex == "female"]
        self.assertEqual(sorted(women), sorted(sum(s1.FEMALE_VOICES.values(), [])))
        for v in women:
            self.assertIn(s1.fallback_voices(v, v[:2])[0], women); self.assertNotIn(v, s1.fallback_voices(v, v[:2]))
        self.assertFalse(set(s1.fallback_voices("en-US-AndrewNeural", "en")) & set(women))
        down = lambda v, rate: v != "es-MX-DaliaNeural"
        with mock.patch.object(s1, "voice_answers", down), mock.patch.object(s1, "synthesize_with_retries", lambda *a, **k: ["w"]), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(s1.synthesize_any_voice("t", "es-MX-DaliaNeural", "+0%", "x", "es")[1], "es-US-PalomaNeural")


if __name__ == "__main__":
    unittest.main()
