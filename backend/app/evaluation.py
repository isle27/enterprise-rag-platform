import re


def metrics(hits, relevant, expected, answer):
    found = set(hits) & relevant
    # The retrieval unit is unique documents, preserving their first chunk's rank.
    retrieved = list(dict.fromkeys(hits))
    first = next((index for index, hit in enumerate(retrieved, 1) if hit in relevant), None)
    expected_tokens = set(re.findall(r"\w+", expected.casefold()))
    answer_tokens = set(re.findall(r"\w+", answer.casefold()))
    return {
        "recall_at_k": len(found) / len(relevant) if relevant else None,
        "precision_at_k": len(found) / len(retrieved)
        if relevant and retrieved
        else (0 if relevant else None),
        "mrr": (1 / first if first else 0) if relevant else None,
        "expected_token_recall": len(expected_tokens & answer_tokens) / max(1, len(expected_tokens)),
    }
