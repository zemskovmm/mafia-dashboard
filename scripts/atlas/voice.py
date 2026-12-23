"""Render private, portable Atlas voice packs. No HTTP listener or runtime inference at the table."""
import argparse
import base64
import io
import json
import os
from pathlib import Path
from tempfile import mkdtemp
import time
import wave

import numpy as np
from scipy.signal import resample_poly

RATE = 24000
STYLES = ('calm', 'authoritative', 'theatrical', 'friendly')
PHRASES = {
    'planning': ('В городе меняется музыка, наступает более глубокая ночь. Мафия просыпается и начинает договариваться. Одна минута на договорку.', 'The night deepens. Mafia, wake up. You have one minute to agree on a plan.'),
    'sleep': ('Мафия договорилась и удаляется.', 'Mafia, go back to sleep.'),
    'greeting': ('Просыпается шериф. Десять секунд на осмотр стола и приветствие ведущего.', 'Sheriff, wake up. Ten seconds to look around and greet the host.'),
    'night': ('В городе ночь. Мафия выходит на охоту.', 'Night falls. The Mafia goes hunting.'),
    'don': ('Просыпается Дон, ищет шерифа.', 'Don, wake up and look for the Sheriff.'),
    'sheriff': ('Просыпается шериф, ищет коварную мафию.', 'Sheriff, wake up and look for the Mafia.'),
    'opening': ('В городе утро. Проснитесь все! Утро недоброе. В нашем мирном городе завелась мафия. Ваша задача, как мирного города, её найти и уничтожить.', 'Wake up, everyone! The Mafia is in town. Your job is to find them and save the city.'),
    'morning': ('В городе утро. Проснитесь все!', 'Morning in the city. Everyone, wake up!'),
    'minute': ('Ваша минута.', 'You have one minute.'),
    'short': ('Ваши тридцать секунд.', 'You have thirty seconds.'),
    'nominate': ('Только выставление кандидатуры.', 'Nominations only.'),
    'warning': ('Десять секунд.', 'Ten seconds.'),
    'expiry': ('Время. Спасибо.', 'Time. Thank you.'),
    'voting': ('Итак, в городе все поговорили. Приступаем к голосованию. На голосование выставлены следующие кандидатуры.', 'Everyone has spoken. We will vote on the following nominees, in order.'),
    'repeat': ('Проводим повторное голосование между игроками.', 'We will vote again on the following players.'),
    'tie': ('У нас автокатастрофа.', 'We have a tie.'),
    'both': ('Кто за то, чтобы оба игрока покинули игровой стол?', 'Who votes for both players to leave the table?'),
    'all': ('Кто за то, чтобы все эти игроки покинули игровой стол?', 'Who votes for all tied players to leave the table?'),
    'stop': ('Стоп!', 'Stop!'),
    'farewell': ('Ваша прощальная минута.', 'You have one minute for your final words.'),
    'red': ('Объявляется стоп-игра. Победа мирного города!', 'Game over. The citizens win!'),
    'black': ('Объявляется стоп-игра. Победа мафии!', 'Game over. The Mafia wins!'),
    'draw': ('Объявляется стоп-игра. Ничья.', 'Game over. A draw.'),
    'cancelled': ('Игра отменена.', 'Game cancelled.'),
}


def lines(language):
    ru = language == 'ru'
    table = {k: v[0 if ru else 1] for k, v in PHRASES.items()}
    words = ('ноль один два три четыре пять шесть семь восемь девять десять' if ru else
             'zero one two three four five six seven eight nine ten').split()
    for i, word in enumerate(words):
        unit = 'голос' if i == 1 else 'голоса' if 2 <= i <= 4 else 'голосов'
        table[f'count{i}'] = f'Это {word} {unit}.' if ru else f'{word.capitalize()} vote{"" if i == 1 else "s"}.'
        if i:
            table[f'player{i}'] = f'Игрок номер {word}.' if ru else f'Player number {word}.'
            table[f'vote{i}'] = (f'Кто за то, чтобы игровой стол покинул игрок номер {word}?' if ru
                                 else f'Who votes for player number {word} to leave the table?')
    return table


def encode(samples):
    y = np.asarray(samples, dtype=np.float32).reshape(-1).copy()
    if not RATE // 5 < len(y) <= 22 * RATE or not np.isfinite(y).all():
        raise ValueError('Invalid audio length or samples')
    y -= y.mean()
    peak = np.max(np.abs(y))
    if peak < .005:
        raise ValueError('Silent cue')
    speech = np.flatnonzero(np.abs(y) >= peak * .025)
    y = y[max(0, speech[0] - 960):speech[-1] + 2400]
    y *= min(.84 / peak, .095 / np.sqrt(np.mean(y * y)))
    y[:120] *= np.linspace(0, 1, 120)
    y[-240:] *= np.linspace(1, 0, 240)
    out = io.BytesIO()
    with wave.open(out, 'wb') as wav:
        wav.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
        wav.writeframes(np.rint(y * 32767).astype('<i2').tobytes())
    return out.getvalue()


def reference(path):
    with wave.open(str(path), 'rb') as wav:
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 48000):
            raise ValueError('Expected 48 kHz mono PCM16 reference')
        if not 48000 <= wav.getnframes() <= 15 * 48000:
            raise ValueError('Reference should be 1–15 seconds')
        samples = np.frombuffer(wav.readframes(wav.getnframes()), '<i2').astype(np.float32)
    y = resample_poly(samples, 1, 2)
    y -= y.mean()
    peaks = np.flatnonzero(np.abs(y) > max(100, np.max(np.abs(y)) * .05))
    if not len(peaks):
        raise ValueError('No signal in reference')
    y = y[max(0, peaks[0] - 4800):peaks[-1] + 6000]
    return y * (.78 / np.max(np.abs(y)))


def render(model, lang, style, sample, text, names):
    import mlx.core as mx
    ref = mx.array(reference(sample), dtype=mx.float32)
    pcm = {}
    phrases = lines(lang)
    for index, name in enumerate(names):
        phrases[f'name{index}'] = name + '.'
    for key, phrase in phrases.items():
        for seed in (17, 51, 82):
            mx.random.seed(seed)
            result = model.generate(text=phrase, ref_audio=ref, ref_text=text,
                                    lang_code='russian' if lang == 'ru' else 'english',
                                    temperature=.73, top_k=40, top_p=.95, verbose=False,
                                    max_tokens=260 if len(phrase) > 85 else 150)
            parts = [np.array(part.audio.astype(mx.float32)).ravel() for part in result]
            if not parts:
                continue
            y = np.concatenate(parts)
            if len(y) / RATE > min(20, 2 + len(phrase) * .15):
                continue
            try:
                pcm[key] = base64.b64encode(encode(y)).decode('ascii')
                break
            except ValueError:
                continue
        else:
            raise ValueError(f'No usable audio for {lang}/{style}/{key}')
    return dict(version=1, language=lang, tone=style, clips=pcm, names=names)


def options():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('config', type=Path, help='Private JSON with paths relative to its directory')
    parser.add_argument('--language', choices=['ru', 'en'], action='append')
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument('--tone', choices=STYLES, action='append')
    selection.add_argument('--audition', choices=('authoritative', 'theatrical'),
                           help='Use one approved reference in a fresh trial directory')
    return parser


def output(root, args):
    dest = root / 'Voices'
    if dest.is_symlink():
        raise ValueError('Refusing linked voice folder')
    dest.mkdir(mode=0o700, exist_ok=True)
    if args.audition:
        trial = Path(mkdtemp(prefix=f'trial-{args.audition}-', dir=dest))
        return trial, [args.audition]
    return dest, args.tone or STYLES


def main():
    os.umask(0o077)
    parser = options()
    args = parser.parse_args()
    root = args.config.resolve().parent
    if root.is_relative_to(Path(__file__).resolve().parents[2]):
        parser.error('Keep voice data outside the repository')
    config = json.loads(args.config.read_text(encoding='utf-8'))
    names = config.get('names', [])
    if (not isinstance(names, list) or len(names) > 32 or
            any(not isinstance(n, str) or not n.strip() or len(n) > 50 or not n.isprintable() for n in names)):
        parser.error('Use up to 32 short public nicknames')
    try:
        dest, styles = output(root, args)
    except ValueError as error:
        parser.error(str(error))
    os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1')
    from mlx_audio.tts.utils import load_model
    model = load_model(str((root / config['model']).resolve(strict=True)))
    if model.sample_rate != RATE or not model.speech_tokenizer.has_encoder:
        raise ValueError('Expected a 24 kHz base model with a speech encoder')
    for lang in args.language or ['ru', 'en']:
        for style in styles:
            take = config['references'][style]
            start = time.monotonic()
            pack = render(model, lang, style, root / take['path'], take['text'], names)
            path = dest / f'{lang}-{style}-{time.time_ns()}.atlas'
            with path.open('x', encoding='utf-8') as out:
                json.dump(pack, out, ensure_ascii=False, separators=(',', ':'))
            print(path.relative_to(root / 'Voices'), len(pack['clips']), 'clips, seconds:', round(time.monotonic() - start, 1), flush=True)


if __name__ == '__main__':
    main()
