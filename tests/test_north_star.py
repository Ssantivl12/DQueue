from hashlib import sha256
from pathlib import Path


def test_readme_preserves_user_north_star():
    text = (Path(__file__).resolve().parents[1] / "README.md").read_text(encoding="utf-8")
    start = "<!-- DQueue North Star · Inicio protegido -->"
    end = "<!-- DQueue North Star · Fin protegido -->"
    assert text.count(start) == text.count(end) == 1
    block = text[text.index(start) : text.index(end) + len(end)]
    assert sha256(block.encode()).hexdigest() == (
        "1834bd2a7f1ec0c65d98db7ea19da4873735fc56863ac4d8a002cd650ff77cb7"
    ), "The North Star requires explicit user authorization to change."
