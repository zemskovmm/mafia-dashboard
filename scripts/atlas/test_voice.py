"""Offline rendering contracts. No recordings, devices, or network required."""
import importlib.util
import io
from pathlib import Path
import unittest
import wave


class VoiceTest(unittest.TestCase):
    def test_bilingual_offline_bank(self):
        path = Path(__file__).with_name('voice.py')
        self.assertTrue(path.is_file(), 'No offline voice renderer installed')
        spec = importlib.util.spec_from_file_location('voice', path)
        voice = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(voice)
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
        for bad in (np.zeros(24000), np.full(24000, np.nan)):
            with self.assertRaises(ValueError):
                voice.encode(bad)


if __name__ == '__main__':
    unittest.main()
