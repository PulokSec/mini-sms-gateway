import pytest

from app.encoding import analyze


@pytest.mark.parametrize("text,enc,units,segments", [
    ("Hello", "GSM7", 5, 1),
    ("a" * 160, "GSM7", 160, 1),                 # exactly one segment
    ("a" * 161, "GSM7", 161, 2),                 # 153 per segment once split
    ("a" * 306, "GSM7", 306, 2),
    ("a" * 307, "GSM7", 307, 3),
    ("{}[]~\\^|€", "GSM7", 18, 1),               # extension chars count 2 each
    ("€" * 80, "GSM7", 160, 1),                  # 80 x 2 = 160 -> still one segment
    ("€" * 81, "GSM7", 162, 2),
    ("Price: 5€ {promo}", "GSM7", 20, 1),
    ("আপনার কোড ১২৩৪", "UCS2", 14, 1),           # Bangla -> UCS-2
    ("ক" * 70, "UCS2", 70, 1),
    ("ক" * 71, "UCS2", 71, 2),                   # 67 per segment once split
    ("ক" * 135, "UCS2", 135, 3),
    ("Hi 🎉", "UCS2", 5, 1),                     # emoji = surrogate pair = 2 units
    ("Hello — world", "UCS2", 13, 1),            # one non-GSM char forces UCS-2 for all
])
def test_encoding_and_segments(text, enc, units, segments):
    r = analyze(text)
    assert (r.encoding, r.units, r.segments) == (enc, units, segments)


async def test_price_is_segments_times_country_price(client):
    from tests.conftest import ACME
    r = await client.post("/v1/messages", headers=ACME,
                          json={"to": "+97150000001", "from": "ACME", "text": "x" * 161})
    assert r.status_code == 202
    assert r.json()["segments"] == 2 and r.json()["price"] == 2 * 25_000
