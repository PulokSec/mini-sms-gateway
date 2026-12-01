"""GSM 03.38 detection, segment counting and pricing. Pure functions, no I/O."""
from dataclasses import dataclass
import math

# GSM 03.38 basic character set (1 septet each).
GSM7_BASIC = set(
    "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?"
    "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
)
# Extension table: sent as ESC + char, so each costs 2 septets.
GSM7_EXTENSION = set("^{}\\[~]|€\f")


@dataclass(frozen=True)
class Encoded:
    encoding: str   # "GSM7" | "UCS2"
    units: int      # GSM7 septets, or UCS-2 16-bit code units
    segments: int


def detect_encoding(text: str) -> str:
    return "GSM7" if all(c in GSM7_BASIC or c in GSM7_EXTENSION for c in text) else "UCS2"


def analyze(text: str) -> Encoded:
    if detect_encoding(text) == "GSM7":
        units = sum(2 if c in GSM7_EXTENSION else 1 for c in text)
        single, multi = 160, 153
        enc = "GSM7"
    else:
        # UTF-16 code units: an emoji outside the BMP is a surrogate pair = 2 units.
        units = len(text.encode("utf-16-le")) // 2
        single, multi = 70, 67
        enc = "UCS2"
    if units <= single:
        segments = 1
    else:
        segments = math.ceil(units / multi)
    return Encoded(enc, units, segments)


def price_for(segments: int, price_per_segment: int) -> int:
    return segments * price_per_segment
