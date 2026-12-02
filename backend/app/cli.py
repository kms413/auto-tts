"""Local command line interface: `say`, `voices` and `tones`.

These commands drive edge-tts directly and never start the HTTP server, so
scripts and agent tools can synthesise audio without a service running. Results
go to stdout, progress and diagnostics to stderr, and `--json` turns the result
into a single machine-readable object. `say --batch` turns one input with
blank-line separated segments into one mp3 (and optional srt) per segment.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import shutil
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from . import tts

# Matches the frontend's default voice so the CLI and the web UI sound alike.
DEFAULT_VOICE = "zh-CN-XiaoxiaoNeural"

# edge-tts streams 48 kbps CBR mono mp3: 6000 bytes per second.
_BYTES_PER_SECOND = 6 * 1000

# Batch segments are blank-line separated blocks, exactly like the web UI's
# batch mode, so the same input produces the same segmentation in both places.
_SEGMENT_BREAK = re.compile(r"\n\s*\n")

# Set before parsing so usage errors can be emitted as JSON as well.
_JSON_ERRORS = False


class CLIError(Exception):
    """A user-facing failure that is reported without a traceback."""


class _Parser(argparse.ArgumentParser):
    """ArgumentParser that mirrors usage errors as JSON when --json is set."""

    def error(self, message: str) -> None:
        if _JSON_ERRORS:
            _emit_json({"ok": False, "error": message})
        super().error(message)


def _force_utf8() -> None:
    """Use UTF-8 on stdio so text and voices survive any console codepage."""
    try:
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except (AttributeError, OSError):
        pass


def _emit_json(payload: dict[str, Any]) -> None:
    json.dump(payload, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    sys.stdout.flush()


def _bounded_int(low: int, high: int):
    """An argparse type that accepts integers within [low, high] only."""

    def parse(value: str) -> int:
        try:
            number = int(value)
        except ValueError:
            raise argparse.ArgumentTypeError(f"expected an integer, got {value!r}") from None
        if not low <= number <= high:
            raise argparse.ArgumentTypeError(f"must be between {low} and {high}")
        return number

    return parse


def _display_path(path: Path) -> str:
    """Prefer a path relative to the working directory for human output."""
    try:
        return str(path.relative_to(Path.cwd()))
    except ValueError:
        return str(path)


def _human_size(size: int) -> str:
    value = float(size)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{int(value)} B" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} GB"


def _format_duration(seconds: float) -> str:
    total = int(round(seconds))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    if minutes:
        return f"{minutes}:{secs:02d}"
    return f"{seconds:.1f}s"


class _Progress:
    """Render chunk progress on stderr; silent when stderr is not a TTY."""

    def __init__(self, enabled: bool, prefix: str = "") -> None:
        self._enabled = enabled
        self._prefix = prefix
        self._last = -1

    async def __call__(self, value: float) -> None:
        if not self._enabled:
            return
        percent = min(100, int(value * 100))
        if percent == self._last:
            return
        self._last = percent
        sys.stderr.write(f"\r  {self._prefix}{percent:3d}%")
        sys.stderr.flush()

    def done(self) -> None:
        if self._enabled:
            sys.stderr.write("\r" + " " * (6 + len(self._prefix)) + "\r")
            sys.stderr.flush()


# ---------------------------------------------------------------------- say


def _read_text(args: argparse.Namespace) -> str:
    """Resolve the input text from the argument, --file or standard input."""
    if args.file and args.text is not None:
        raise CLIError("give either TEXT or --file, not both")
    if args.file:
        try:
            text = Path(args.file).read_text(encoding="utf-8")
        except OSError as exc:
            raise CLIError(f"cannot read {args.file}: {exc.strerror or exc}") from exc
    elif args.text == "-":
        text = sys.stdin.read()
    elif args.text is not None:
        text = args.text
    elif not sys.stdin.isatty():
        text = sys.stdin.read()
    else:
        raise CLIError("no text given (pass TEXT, '-', --file, or pipe stdin)")
    if not text.strip():
        raise CLIError("the text is empty")
    return text


def _unique_path(path: Path) -> Path:
    """Return *path*, or a numbered sibling when it is already taken."""
    if not path.exists():
        return path
    index = 2
    while True:
        candidate = path.with_name(f"{path.stem}-{index}{path.suffix}")
        if not candidate.exists():
            return candidate
        index += 1


def _default_out_path() -> Path:
    """A fresh `auto-tts-<timestamp>.mp3` path in the working directory."""
    stamp = time.strftime("%Y%m%d-%H%M%S")
    return _unique_path(Path.cwd() / f"auto-tts-{stamp}.mp3")


def _default_batch_dir() -> Path:
    """A fresh `auto-tts-<timestamp>` directory in the working directory."""
    stamp = time.strftime("%Y%m%d-%H%M%S")
    return _unique_path(Path.cwd() / f"auto-tts-{stamp}")


def _resolve_srt(args: argparse.Namespace, out_path: Path | None) -> Path | None:
    """Return the SRT destination; `--srt` alone means next to the audio."""
    if args.srt is None:
        return None
    if args.srt:
        return Path(args.srt)
    if out_path is None:
        raise CLIError("--srt needs a path when the audio goes to stdout")
    return out_path.with_suffix(".srt")


def _resolve_prosody(args: argparse.Namespace) -> tuple[int, int, int]:
    """Apply the tone preset, letting explicit rate/volume/pitch overrides win."""
    preset = next(tone for tone in tts.TONE_PRESETS if tone["key"] == args.tone)
    rate = preset["rate"] if args.rate is None else args.rate
    volume = preset["volume"] if args.volume is None else args.volume
    pitch = preset["pitch"] if args.pitch is None else args.pitch
    return rate, volume, pitch


def _batch_dir(args: argparse.Namespace) -> Path:
    """Resolve the batch output directory, rejecting values that look like files."""
    if not args.out:
        return _default_batch_dir()
    out_dir = Path(args.out)
    if out_dir.is_file():
        raise CLIError(f"--batch needs an output directory, but {args.out} is a file")
    if out_dir.suffix.lower() in (".mp3", ".srt"):
        raise CLIError(f"--batch needs an output directory, but {args.out} looks like a file")
    return out_dir


def _cmd_say_batch(args: argparse.Namespace, text: str) -> int:
    """Synthesise every blank-line separated segment into its own mp3 (+srt)."""
    if args.out == "-":
        raise CLIError("--batch writes one file per segment; -o must be an output directory")
    if args.srt:
        raise CLIError("give --srt without a path in --batch mode; every segment gets its own .srt")

    segments = [part.strip() for part in _SEGMENT_BREAK.split(text) if part.strip()]
    if not segments:
        raise CLIError("the text is empty")

    out_dir = _batch_dir(args)
    created_dir = not out_dir.exists()
    rate, volume, pitch = _resolve_prosody(args)
    total = len(segments)
    width = max(3, len(str(total)))
    want_srt = args.srt is not None
    progress_enabled = not args.quiet and sys.stderr.isatty()

    async def run_all() -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        for index, segment in enumerate(segments, start=1):
            audio_path = out_dir / f"{index:0{width}d}.mp3"
            srt_path = audio_path.with_suffix(".srt") if want_srt else None
            item: dict[str, Any] = {
                "index": index,
                "chars": len(segment),
                "path": str(audio_path),
                "ok": True,
            }
            progress = _Progress(enabled=progress_enabled, prefix=f"[{index}/{total}] ")
            try:
                size = await tts.synthesize(
                    segment,
                    args.voice,
                    tts.format_rate(rate),
                    tts.format_volume(volume),
                    tts.format_pitch(pitch),
                    audio_path,
                    srt_path=srt_path,
                    on_progress=progress,
                )
            except Exception as exc:  # noqa: BLE001 - one bad segment must not stop the batch
                item["ok"] = False
                item["error"] = str(exc) or exc.__class__.__name__
            else:
                item["size_bytes"] = size
                item["duration_seconds"] = round(size / _BYTES_PER_SECOND, 1)
                item["srt_path"] = (
                    str(srt_path) if srt_path is not None and srt_path.is_file() else None
                )
            progress.done()
            results.append(item)
        return results

    results = asyncio.run(run_all())
    failed = sum(1 for item in results if not item["ok"])
    if created_dir:
        # A run that produced no files should not leave an empty directory behind.
        try:
            out_dir.rmdir()
        except OSError:
            pass
    payload: dict[str, Any] = {
        "ok": failed == 0,
        "dir": str(out_dir),
        "count": total,
        "succeeded": total - failed,
        "failed": failed,
        "voice": args.voice,
        "tone": args.tone,
        "rate": rate,
        "volume": volume,
        "pitch": pitch,
        "results": results,
    }

    if args.json:
        _emit_json(payload)
    else:
        for item in results:
            if not item["ok"]:
                sys.stderr.write(f"auto-tts: segment {item['index']} failed: {item['error']}\n")
                continue
            sys.stdout.write(
                f"{_display_path(Path(item['path']))}  "
                f"({_format_duration(item['duration_seconds'])}, {_human_size(item['size_bytes'])})\n"
            )
            if item["srt_path"]:
                sys.stdout.write(f"{_display_path(Path(item['srt_path']))}\n")
    return 1 if failed else 0


def _cmd_say(args: argparse.Namespace) -> int:
    text = _read_text(args)
    if args.batch:
        return _cmd_say_batch(args, text)

    rate, volume, pitch = _resolve_prosody(args)

    to_stdout = args.out == "-"
    if to_stdout and args.json:
        raise CLIError("--json cannot be combined with -o -")
    out_path = None if to_stdout else (Path(args.out) if args.out else _default_out_path())
    srt_path = _resolve_srt(args, out_path)
    if srt_path is not None:
        srt_path.parent.mkdir(parents=True, exist_ok=True)
    progress = _Progress(enabled=not args.quiet and sys.stderr.isatty())

    async def synth(media_path: Path) -> int:
        return await tts.synthesize(
            text,
            args.voice,
            tts.format_rate(rate),
            tts.format_volume(volume),
            tts.format_pitch(pitch),
            media_path,
            srt_path=srt_path,
            on_progress=progress,
        )

    if to_stdout:
        with tempfile.TemporaryDirectory(prefix="auto-tts-") as tmp:
            tmp_path = Path(tmp) / "say.mp3"
            size = asyncio.run(synth(tmp_path))
            progress.done()
            with tmp_path.open("rb") as handle:
                shutil.copyfileobj(handle, sys.stdout.buffer)
            sys.stdout.buffer.flush()
        if not args.quiet:
            sys.stderr.write(f"auto-tts: wrote {size} bytes to stdout\n")
    else:
        size = asyncio.run(synth(out_path))
        progress.done()

    payload: dict[str, Any] = {
        "ok": True,
        "path": None if to_stdout else str(out_path),
        "srt_path": (
            str(srt_path) if srt_path is not None and srt_path.is_file() else None
        ),
        "size_bytes": size,
        "duration_seconds": round(size / _BYTES_PER_SECOND, 1),
        "voice": args.voice,
        "tone": args.tone,
        "rate": rate,
        "volume": volume,
        "pitch": pitch,
        "chars": len(text),
    }

    if args.json:
        _emit_json(payload)
    elif not to_stdout:
        sys.stdout.write(
            f"{_display_path(out_path)}  "
            f"({_format_duration(payload['duration_seconds'])}, {_human_size(size)})\n"
        )
        if payload["srt_path"]:
            sys.stdout.write(f"{_display_path(srt_path)}\n")
    return 0


# ------------------------------------------------------------------- voices


def _cmd_voices(args: argparse.Namespace) -> int:
    voices = asyncio.run(tts.list_voices())
    items = []
    for voice in voices:
        item = {
            "name": voice["ShortName"],
            "locale": voice["Locale"],
            "gender": voice["Gender"],
            "friendly_name": voice.get("FriendlyName", voice["ShortName"]),
        }
        if args.locale and not item["locale"].lower().startswith(args.locale.lower()):
            continue
        if args.gender and item["gender"].lower() != args.gender:
            continue
        items.append(item)
    items.sort(key=lambda item: (item["locale"], item["name"]))

    if args.json:
        _emit_json({"ok": True, "count": len(items), "voices": items})
        return 0
    if not items:
        sys.stderr.write("auto-tts: no voices matched the filter\n")
        return 0
    width = max(len(item["name"]) for item in items)
    for item in items:
        sys.stdout.write(f"{item['name']:<{width}}  {item['gender']:<6}  {item['locale']}\n")
    return 0


# -------------------------------------------------------------------- tones


def _cmd_tones(args: argparse.Namespace) -> int:
    tones = tts.list_tones()
    if args.json:
        _emit_json({"ok": True, "count": len(tones), "tones": tones})
        return 0
    for tone in tones:
        sys.stdout.write(
            f"{tone['key']:<10}  "
            f"rate {tts.format_rate(tone['rate']):>5}  "
            f"volume {tts.format_volume(tone['volume']):>5}  "
            f"pitch {tts.format_pitch(tone['pitch']):>6}\n"
        )
    return 0


# ------------------------------------------------------------------ argparse


def _build_parser() -> _Parser:
    parser = _Parser(
        prog="auto-tts",
        description="Local synthesis commands; the HTTP server is not required.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    common = _Parser(add_help=False)
    common.add_argument("--json", action="store_true", help="print one JSON object to stdout")
    common.add_argument("-q", "--quiet", action="store_true", help="suppress progress output")

    say = subparsers.add_parser(
        "say",
        parents=[common],
        help="synthesise text to an mp3 file",
        description="Synthesise text to an mp3 file without starting the server.",
        epilog=(
            "examples:\n"
            "  auto-tts say \"hello world\" -o hello.mp3\n"
            '  auto-tts say "hello" -o hello.mp3 --srt        # subtitles next to the audio\n'
            "  echo \"long article\" | auto-tts say - -o article.mp3\n"
            "  auto-tts say --file article.txt -v zh-CN-YunxiNeural -t newscast -o article.mp3\n"
            "  auto-tts say \"stream me\" -o - > out.mp3       # audio on stdout\n"
            "\n"
            "batch mode (--batch):\n"
            "  The input is split on blank lines, exactly like the web UI's batch mode,\n"
            "  and every segment becomes its own mp3. -o is then an output directory\n"
            "  (default: auto-tts-<timestamp>/ in the working directory) and the files\n"
            "  are numbered 001.mp3, 002.mp3, ...; wider numbers appear when needed.\n"
            "  --srt without a path writes 001.srt next to each mp3. A failing segment\n"
            "  does not stop the rest; the exit code is 1 when any segment failed.\n"
            "  With --json, stdout holds one object with count/succeeded/failed and a\n"
            "  results array carrying the path, srt_path and error of every segment.\n"
            "  auto-tts say --batch --file scenes.txt -o out/ --srt\n"
            "  cat scenes.txt | auto-tts say - --batch -o out/ --srt --json\n"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    say.add_argument("text", nargs="?", default=None, help="text to synthesise; '-' reads stdin")
    say.add_argument("-f", "--file", default=None, metavar="PATH", help="read the text from a UTF-8 file")
    say.add_argument("--batch", action="store_true", help="split the input on blank lines and write one mp3 per segment")
    say.add_argument("-o", "--out", default=None, metavar="PATH", help="output mp3 path (default: auto-named in the working directory; '-' streams to stdout); with --batch an output directory")
    say.add_argument("-v", "--voice", default=DEFAULT_VOICE, metavar="NAME", help=f"edge-tts voice short name (default: {DEFAULT_VOICE})")
    say.add_argument("-t", "--tone", default=tts.DEFAULT_TONE, choices=[tone["key"] for tone in tts.TONE_PRESETS], help=f"tone preset (default: {tts.DEFAULT_TONE})")
    say.add_argument("--rate", type=_bounded_int(-100, 200), default=None, help="speaking rate delta in percent; overrides the tone")
    say.add_argument("--volume", type=_bounded_int(-100, 100), default=None, help="volume delta in percent; overrides the tone")
    say.add_argument("--pitch", type=_bounded_int(-100, 100), default=None, help="pitch delta in Hz; overrides the tone")
    say.add_argument("--srt", nargs="?", const="", default=None, metavar="PATH", help="also write an SRT file; without a path it sits next to the audio (one per segment with --batch)")

    voices = subparsers.add_parser(
        "voices",
        parents=[common],
        help="list the available voices",
        description="List the edge-tts voice catalogue without starting the server.",
    )
    voices.add_argument("--locale", default=None, metavar="PREFIX", help="only voices whose locale starts with PREFIX (e.g. zh, zh-CN)")
    voices.add_argument("--gender", type=str.lower, choices=["male", "female"], default=None, metavar="GENDER", help="only voices of this gender")

    subparsers.add_parser(
        "tones",
        parents=[common],
        help="list the speaking-tone presets",
        description="List the speaking-tone presets (rate/volume/pitch triples).",
    )
    return parser


def _run(handler, args: argparse.Namespace) -> int:
    try:
        return handler(args)
    except CLIError as exc:
        message = str(exc)
    except KeyboardInterrupt:
        sys.stderr.write("\nauto-tts: interrupted\n")
        return 130
    except Exception as exc:  # noqa: BLE001 - the message is surfaced to the user
        message = str(exc) or exc.__class__.__name__
    if args.json:
        _emit_json({"ok": False, "error": message})
    sys.stderr.write(f"auto-tts: {message}\n")
    return 1


def main(argv: list[str] | None = None) -> int:
    global _JSON_ERRORS
    _force_utf8()
    argv = list(sys.argv[1:] if argv is None else argv)
    _JSON_ERRORS = "--json" in argv
    parser = _build_parser()
    args = parser.parse_args(argv)
    _JSON_ERRORS = args.json

    handlers = {"say": _cmd_say, "voices": _cmd_voices, "tones": _cmd_tones}
    return _run(handlers[args.command], args)


if __name__ == "__main__":
    raise SystemExit(main())
