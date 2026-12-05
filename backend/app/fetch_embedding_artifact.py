from hashlib import file_digest
from shutil import copyfileobj
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

from app.embeddings import ARTIFACT_REVISION, MODEL_DIR

ARTIFACTS = {
    "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
    "onnx/model_int8.onnx": "bf64d05457cb391fa88d045faf5927a15ea36d96228ddf23ea970087afdc1197",
}


def matches(path, checksum):
    if not path.is_file():
        return False
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest() == checksum


def main():
    origin = f"https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/{ARTIFACT_REVISION}"
    MODEL_DIR.mkdir(exist_ok=True)
    for name, checksum in ARTIFACTS.items():
        target = MODEL_DIR / name.split("/")[-1]
        if matches(target, checksum):
            target.chmod(0o644)
            continue
        with NamedTemporaryFile(dir=MODEL_DIR, delete=False) as output:
            temporary = MODEL_DIR / output.name
            try:
                with output, urlopen(f"{origin}/{name}", timeout=120) as source:
                    copyfileobj(source, output)
                if not matches(temporary, checksum):
                    raise RuntimeError(f"Pinned BGE artifact failed its SHA-256 check: {target.name}")
                temporary.chmod(0o644)
                temporary.replace(target)
            finally:
                temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
