import json
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch


BACKEND_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_ROOT))

# Export probing does not need application configuration or media binaries.
# Stub those imports so these unit tests never load backend/.env.
settings_module = types.ModuleType("app.core.settings")
settings_module.settings = types.SimpleNamespace(EXPORT_DIR=str(BACKEND_ROOT / "test-data" / "exports"), TEMP_DIR=str(BACKEND_ROOT / "test-data" / "tmp"), FONT_DIR=str(BACKEND_ROOT / "fonts"), EXPORT_MAX_HEIGHT=0, EXPORT_PRESET="ultrafast", EXPORT_CRF=18)
sys.modules.setdefault("app.core.settings", settings_module)
media_module = types.ModuleType("app.services.media")
media_module.get_ffmpeg_cmd = lambda: "ffmpeg"
media_module.get_ffprobe_cmd = lambda: "ffprobe"
sys.modules.setdefault("app.services.media", media_module)

from app.services import export


class ProbeVideoTests(unittest.TestCase):
    def test_audio_only_source_uses_safe_canvas_and_container_duration(self):
        probe_result = types.SimpleNamespace(
            stdout=json.dumps({"streams": [], "format": {"duration": "12.5"}})
        )
        with patch.object(export.subprocess, "run", return_value=probe_result):
            metadata = export.probe_video(Path("voiceover.wav"))

        self.assertEqual(metadata, {
            "width": 1920,
            "height": 1080,
            "fps": "30/1",
            "duration": 12.5,
            "has_video": False,
        })

    def test_video_source_keeps_its_dimensions_and_frame_rate(self):
        probe_result = types.SimpleNamespace(stdout=json.dumps({
            "streams": [{"width": 1280, "height": 720, "avg_frame_rate": "25/1", "duration": "8"}],
            "format": {"duration": "8"},
        }))
        with patch.object(export.subprocess, "run", return_value=probe_result):
            metadata = export.probe_video(Path("clip.mp4"))

        self.assertEqual(metadata, {
            "width": 1280,
            "height": 720,
            "fps": "25/1",
            "duration": 8.0,
            "has_video": True,
        })

    def test_source_bitrate_budget_stays_below_input_with_audio_headroom(self):
        source = types.SimpleNamespace(is_file=lambda: True, stat=lambda: types.SimpleNamespace(st_size=1_000_000))
        bitrate = export.source_matched_video_bitrate(source, {"duration": 10, "audio_bitrate": 128_000})

        self.assertEqual(bitrate, 576_000)

    def test_source_bitrate_budget_returns_none_without_duration(self):
        source = types.SimpleNamespace(is_file=lambda: True, stat=lambda: types.SimpleNamespace(st_size=1_000_000))
        self.assertIsNone(export.source_matched_video_bitrate(source, {"duration": 0}))


class PremiumExportTests(unittest.TestCase):
    def test_premium_export_uses_stacked_text_glow_and_premium_geometry(self):
        style = {
            "premium": {
                "enabled": True,
                "accentColor": "#5B6CFF",
                "glowColor": "#4055F5",
                "glowBlur": [6, 18, 40, 80],
                "glowIntensity": 1,
                "neonLayers": 4,
                "fontFamily": "Poppins",
                "fontSizeBase": 5.5,
                "ratioScale": 1.8,
                "maxWidthPercent": 88,
                "positionY": 65,
                "quality": 2,
                "dropShadow": {"enabled": True, "x": 0, "y": 2, "blur": 8, "color": "#000000", "opacity": 60},
                "wordsPerChunk": {"max": 4},
                "caseTransform": "lowercase",
                "fontWeight": {"support": 600, "emphasis": 800},
                "emphasisStrategy": "last",
                "inDuration": 120,
                "outDuration": 80,
                "zIndex": {"glow": 0, "fill": 1},
            }
        }
        cues = [{
            "start": 0,
            "end": 2,
            "text": "this subtitle app zooms captions all done automatically",
            "words": [
                {"text": token, "start": index * .25, "end": (index + 1) * .25}
                for index, token in enumerate("this subtitle app zooms captions all done automatically".split())
            ],
        }]

        ass = export.build_ass(cues, style, 1080, 1920)

        self.assertIn("PlayResX: 2160", ass)
        self.assertIn("PlayResY: 3840", ass)
        self.assertIn(r"\N", ass)
        self.assertIn(r"\fs380.16", ass)
        self.assertIn(r"\blur", ass)
        sweep_lines = [line for line in ass.splitlines() if line.startswith("Dialogue: 2,")]
        self.assertTrue(sweep_lines)
        self.assertTrue(all(r"\clip(1,m " in line for line in sweep_lines))
        self.assertTrue(all(r"\t(" not in line for line in sweep_lines))
        self.assertIn("automatically", ass)
        self.assertNotIn("BorderStyle=3", ass)

    def test_ass_premium_breaks_long_phrase_into_width_safe_whole_word_chunks(self):
        style = {"premium": {
            "enabled": True, "accentColor": "#5638FF", "glowColor": "#5B8CFF",
            "gradientEnabled": False, "accentGradient": ["#1F4BFF", "#3FA0FF"],
            "glowExposure": .3, "glowRadius": 1, "fontFamily": "Poppins", "fontSizeBase": 5.5,
            "ratioScale": 1.8, "maxWidthPercent": 88, "positionY": 67, "quality": 2,
            "wordsPerChunk": {"max": 4}, "emphasisStrategy": "last", "caseTransform": "lowercase",
            "fontWeight": {"support": 600, "emphasis": 800}, "inDuration": 120, "outDuration": 80,
        }}
        phrase = "endukante ee unit prices"
        cue = {"start": 0, "end": 1.2, "text": phrase, "words": [
            {"text": word, "start": index * .3, "end": (index + 1) * .3}
            for index, word in enumerate(phrase.split())
        ]}

        ass = export.build_ass([cue], style, 1080, 1920)

        self.assertIn(r"\q2", ass)
        self.assertIn(r"endukante ee\N{", ass)
        self.assertIn("}unit\n", ass)
        self.assertIn("}prices", ass)
        self.assertNotIn("chepinchukond\\Ni", ass)


class HormoziExportTests(unittest.TestCase):
    def test_word_highlight_tracks_timestamps_and_uses_pop_animation(self):
        style = {
            "fontFamily": "Montserrat",
            "scale": 100,
            "position": {"x": 50, "y": 63},
            "stroke": {"enabled": True, "widthPx": 6, "color": "#000000"},
            "hormozi": {"enabled": True, "highlightColor": "#00FF66"},
        }
        cue = {
            "start": 0,
            "end": 1.5,
            "text": "my new idea",
            "words": [
                {"text": "my", "start": 0, "end": .4},
                {"text": "new", "start": .4, "end": .9},
                {"text": "idea", "start": .9, "end": 1.5},
            ],
        }

        ass = export.build_ass([cue], style, 1080, 1920)
        events = [line for line in ass.splitlines() if line.startswith("Dialogue:")]

        self.assertEqual(len(events), 3)
        self.assertIn("Montserrat", ass)
        self.assertIn("MY", events[0])
        self.assertIn("NEW", events[1])
        self.assertIn("IDEA", events[2])
        self.assertIn("&H0066FF00", events[1])
        self.assertIn(r"\fscx85.0\fscy85\t(0,70", events[0])
        self.assertIn(r"\pos(540,1210)", ass)

    def test_word_times_are_distributed_when_provider_timestamps_are_missing(self):
        style = {"hormozi": {"enabled": True}}
        cue = {"start": 1, "end": 3, "text": "hello there"}

        ass = export.build_ass([cue], style, 1080, 1920)
        events = [line for line in ass.splitlines() if line.startswith("Dialogue:")]

        self.assertEqual(len(events), 2)
        self.assertIn("0:00:01.00,0:00:02.00", events[0])
        self.assertIn("0:00:02.00,0:00:03.00", events[1])

    def test_telugu_and_hindi_words_select_script_fallback_fonts(self):
        style = {"hormozi": {"enabled": True}}
        cue = {"start": 0, "end": 2, "text": "తెలుగు हिंदी", "words": [
            {"text": "తెలుగు", "start": 0, "end": 1},
            {"text": "हिंदी", "start": 1, "end": 2},
        ]}

        ass = export.build_ass([cue], style, 1080, 1920)

        self.assertIn(r"\fnNoto Sans Telugu", ass)
        self.assertIn(r"\fnNoto Sans Devanagari", ass)

if __name__ == "__main__":
    unittest.main()
