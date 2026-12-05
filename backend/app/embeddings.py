from functools import lru_cache
from pathlib import Path
from threading import Lock

import math

from app.inference import InferenceError

ARTIFACT_REVISION = "ea104dacec62c0de699686887e3f920caeb4f3e3"
BGE_ID = f"bge-small-en-v1.5:int8-cls-512-v1@{ARTIFACT_REVISION}"
BGE_DIMENSION = 384
MODEL_DIR = Path(__file__).resolve().parents[1] / "embedding_model"
BGE_TABLE = "embeddings_bge_v1"
CPU_PROVIDER = "CPUExecutionProvider"
lock = Lock()


@lru_cache
def encoder():
    import onnxruntime as ort
    from tokenizers import Tokenizer

    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    tokenizer = Tokenizer.from_file(str(MODEL_DIR / "tokenizer.json"))
    tokenizer.no_padding()
    tokenizer.enable_truncation(max_length=512, stride=32)
    session = ort.InferenceSession(
        str(MODEL_DIR / "model_int8.onnx"), sess_options=options, providers=[CPU_PROVIDER]
    )
    if session.get_providers() != [CPU_PROVIDER]:
        raise RuntimeError("BGE ONNX session did not activate CPUExecutionProvider exclusively")
    return tokenizer, session


def bge_embed(inputs, query=False):
    try:
        import numpy as np

        prefix = "Represent this sentence for searching relevant passages: " if query else ""
        results = []
        with lock:
            tokenizer, session = encoder()
            names = [node.name for node in session.get_inputs()]
            for text in inputs:
                tokens = tokenizer.encode(prefix + text)
                windows = []
                for item in [tokens, *tokens.overflowing]:
                    fields = {
                        "input_ids": item.ids,
                        "attention_mask": item.attention_mask,
                        "token_type_ids": item.type_ids,
                    }
                    hidden = session.run(
                        ["last_hidden_state"],
                        {name: np.asarray([fields[name]], dtype=np.int64) for name in names},
                    )[0]
                    cls = hidden[0, 0]
                    windows.append(cls / np.linalg.norm(cls))
                mean = np.mean(windows, axis=0)
                results.append((mean / np.linalg.norm(mean)).tolist())
        return validate_embeddings(results, len(inputs), BGE_DIMENSION)
    except Exception as exc:
        raise InferenceError("BGE embedding generation failed") from exc


def validate_embeddings(vectors, count, dimension):
    if len(vectors) != count or any(
        len(item) != dimension
        or not all(isinstance(x, (float, int)) and math.isfinite(x) for x in item)
        or not any(item)
        for item in vectors
    ):
        raise InferenceError("BGE returned invalid vectors")
    return vectors


@lru_cache
def verify_encoder():
    bge_embed(["Citeframe embedding readiness"])
    return True
