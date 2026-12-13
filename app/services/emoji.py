"""Clans are stored without variation selectors: itd sends the same emoji with
and without them, and the forms must compare equal"""

VARIATION_SELECTORS = "︎️"


def normalize_emoji(value: str) -> str:
    return value.translate({ord(char): None for char in VARIATION_SELECTORS})
