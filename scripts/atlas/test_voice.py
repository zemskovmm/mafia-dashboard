"""Offline rendering contracts. No recordings, devices, or network required."""
from contextlib import redirect_stderr
import importlib.util
import io
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import wave


class VoiceTest(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).with_name('voice.py')
        self.assertTrue(path.is_file(), 'No offline voice renderer installed')
        spec = importlib.util.spec_from_file_location('voice', path)
        voice = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(voice)
        self.voice = voice

    def test_audition_isolates_one_expressive_reference(self):
        voice = self.voice
        with TemporaryDirectory() as folder:
            root = Path(folder)
            original = root / 'Voices'
            args = voice.options().parse_args(['fixture'])
            self.assertEqual(voice.output(root, args), (original, voice.STYLES))
            args = voice.options().parse_args(['fixture', '--tone', 'calm'])
            self.assertEqual(voice.output(root, args), (original, ['calm']))
            trials = set()
            for tone in ('authoritative', 'theatrical', 'authoritative'):
                args = voice.options().parse_args(['fixture', '--language', 'ru', '--audition', tone])
                dest, styles = voice.output(root, args)
                self.assertEqual(styles, [tone])
                self.assertEqual(args.language, ['ru'])
                self.assertEqual(dest.parent, original)
                self.assertTrue(dest.is_dir())
                self.assertNotIn(dest, trials)
                trials.add(dest)
            for invalid in (['--audition', 'calm'], ['--tone', 'friendly', '--audition', 'theatrical']):
                with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                    voice.options().parse_args(['fixture', *invalid])

    def test_bilingual_offline_bank(self):
        voice = self.voice
        ru, en = voice.lines('ru'), voice.lines('en')
        self.assertEqual(ru.keys(), en.keys())
        self.assertIn('игровой стол покинул игрок номер семь', ru['vote7'])
        self.assertIn('ten', en['vote10'])
        self.assertEqual(ru['count5'], 'Это пять голосов.')
        self.assertEqual(ru['stop'], 'Стоп!')
        self.assertEqual(len(set(ru.values())), len(ru))
        for i in range(1, 11):
            for k in ('vote', 'player', 'count'):
                self.assertIn(k + str(i), ru)
        import numpy as np
        tone = np.sin(np.arange(24000) * 0.1).astype(np.float32)
        padded = np.pad(tone, 24000)
        with wave.open(io.BytesIO(voice.encode(padded))) as wav:
            self.assertEqual((wav.getframerate(), wav.getsampwidth(), wav.getnchannels()), (24000, 2, 1))
            self.assertLess(wav.getnframes(), 30000)
            self.assertGreater(wav.getnframes(), 24000)
        # Short quiet bursts on both sides of the vowel must survive trimming and fades.
        edge = np.tile([.015, -.015], 60)
        vowel = np.tile([.5, -.5], 6000)
        data = voice.encode(np.pad(np.concatenate([edge, vowel, edge]), 4800))
        self.assertEqual(data[:4], b'RIFF')
        with wave.open(io.BytesIO(data)) as wav:
            pcm = np.frombuffer(wav.readframes(wav.getnframes()), '<i2')
        active = np.flatnonzero(pcm)
        self.assertEqual(len(active), len(vowel) + 2 * len(edge))
        self.assertGreaterEqual(active[0], 900)
        self.assertGreaterEqual(len(pcm) - active[-1], 2300)
        for bad in (np.zeros(24000), np.full(24000, np.nan)):
            with self.assertRaises(ValueError):
                voice.encode(bad)


if __name__ == '__main__':
    unittest.main()
