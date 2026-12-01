"""Request validation. We never 'fix' input (no stripping spaces, no adding '+')."""
import re

from .core import NewMessage
from .encoding import analyze

E164 = re.compile(r"^\+[1-9][0-9]{7,14}$")
ALPHA_SENDER = re.compile(r"^(?=.*[A-Za-z])[A-Za-z0-9 ]{1,11}$")
NUMERIC_SENDER = re.compile(r"^\+?[0-9]{3,15}$")
MAX_TEXT = 1600  # ~10 GSM-7 segments


class ValidationFailed(Exception):
    def __init__(self, code: str, message: str, field: str | None = None, index: int | None = None):
        self.code, self.message, self.field, self.index = code, message, field, index

    def as_dict(self) -> dict:
        d = {"code": self.code, "message": self.message}
        if self.field:
            d["field"] = self.field
        if self.index is not None:
            d["index"] = self.index
        return d


def find_price(to: str, prices: dict[str, int]) -> int | None:
    """Longest matching country prefix wins (+1 vs +1242 style overlaps)."""
    for n in range(min(5, len(to)), 1, -1):
        p = prices.get(to[:n])
        if p is not None:
            return p
    return None


def prepare(raw: dict, prices: dict[str, int], index: int | None = None) -> NewMessage:
    if not isinstance(raw, dict):
        raise ValidationFailed("INVALID_BODY", "message must be a JSON object", index=index)
    to, sender, text, ref = raw.get("to"), raw.get("from"), raw.get("text"), raw.get("client_ref")
    if not isinstance(to, str) or not E164.match(to):
        raise ValidationFailed("INVALID_PHONE_NUMBER",
                               "'to' must be E.164: '+' then country code and number, 8-15 digits, no spaces",
                               "to", index)
    if not isinstance(sender, str) or not (ALPHA_SENDER.match(sender) or NUMERIC_SENDER.match(sender)):
        raise ValidationFailed("INVALID_SENDER", "'from' must be 1-11 letters/digits or a numeric sender up to 15 digits",
                               "from", index)
    if not isinstance(text, str) or len(text) == 0:
        raise ValidationFailed("INVALID_TEXT", "'text' must be a non-empty string", "text", index)
    if len(text) > MAX_TEXT:
        raise ValidationFailed("TEXT_TOO_LONG", f"'text' is limited to {MAX_TEXT} characters", "text", index)
    if ref is not None and (not isinstance(ref, str) or len(ref) > 64):
        raise ValidationFailed("INVALID_CLIENT_REF", "'client_ref' must be a string up to 64 characters",
                               "client_ref", index)
    pps = find_price(to, prices)
    if pps is None:
        raise ValidationFailed("UNSUPPORTED_DESTINATION", f"no price for destination {to}", "to", index)
    enc = analyze(text)
    return NewMessage(to=to, sender=sender, text=text, client_ref=ref, encoding=enc.encoding,
                      segments=enc.segments, price=enc.segments * pps)
