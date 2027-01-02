"""python tools/test_title.py -- the dashboard name is the YouTube title (no network)."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import youtube_upload as yu

GEMINI = {"title": "Gemini's own title", "description": "About it.", "tags": ["one"]}


class Title(unittest.TestCase):
    def build(self, settings, saved=None, gen=GEMINI):
        with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()), \
                mock.patch.object(yu, "llm_metadata", lambda *a, **k: dict(gen)):
            p = Path(d) / "es" / "my-video"
            p.mkdir(parents=True)
            (p / "script.txt").write_text("Some words here. And more.", encoding="utf-8")
            (p / "video.json").write_text(json.dumps(settings), encoding="utf-8")
            if saved: (p / "youtube.json").write_text(json.dumps(saved), encoding="utf-8")
            out = yu.build_metadata(p)
            f = p / "youtube.json"
            return out, json.loads(f.read_text(encoding="utf-8")) if f.exists() else {}

    def test_typed_name_is_kept_word_for_word(self):
        for t in ('¿Qué PASA? "6 Tricks" 🔥', '"Quoted"', "my video 2", "نئی ویڈیو 1"):
            for extra in ({}, {"format": "speaker", "speaker": "Ana"}):
                out, saved = self.build({"title": t, **extra})
                self.assertEqual((out["title"], saved["title"]), (t, t))
                self.assertEqual((out["description"], out["tags"]), ("About it.", ["one"]))  # still written for you
            self.assertEqual(self.build({"title": t}, saved=GEMINI)[0]["title"], t)  # an earlier try's title doesn't win
            self.assertEqual(self.build({"title": t}, gen={})[0]["title"], t)

    def test_without_one_it_is_as_before(self):
        self.assertEqual(self.build({})[0]["title"], "Gemini's own title")
        self.assertEqual(self.build({}, gen={})[0]["title"], "My Video")


if __name__ == "__main__":
    unittest.main()
