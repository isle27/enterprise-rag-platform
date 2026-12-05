import csv
import io
import re
import zipfile
from dataclasses import dataclass
from pathlib import PurePath

import pymupdf
from docx import Document

MAX_TEXT = 750_000
MAX_PAGES = 300
EXTENSIONS = {".pdf", ".docx", ".txt", ".md", ".csv"}


class DocumentError(ValueError):
    pass


@dataclass(frozen=True)
class Part:
    body: str
    page: int | None = None
    section: str | None = None


def validate(name, data, limit, *, archive_limit=30_000_000):
    suffix = PurePath(name).suffix.lower()
    if suffix not in EXTENSIONS or not 0 < len(data) <= limit:
        raise DocumentError("Unsupported file type or file size")
    if suffix == ".pdf" and not data.startswith(b"%PDF-"):
        raise DocumentError("Invalid PDF signature")
    if suffix == ".docx":
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                names = archive.namelist()
                if (
                    "word/document.xml" not in names
                    or len(names) > 2000
                    or sum(info.file_size for info in archive.infolist()) > archive_limit
                ):
                    raise DocumentError("Invalid or oversized DOCX archive")
        except zipfile.BadZipFile as exc:
            raise DocumentError("Invalid DOCX archive") from exc
    if suffix in {".txt", ".md", ".csv"}:
        try:
            if "\x00" in data.decode("utf-8-sig"):
                raise DocumentError("Text contains binary content")
        except UnicodeDecodeError as exc:
            raise DocumentError("Text files must use UTF-8") from exc
    return suffix


def checked_text_length(total, text):
    total += len(text)
    if total > MAX_TEXT:
        raise DocumentError("Extracted text exceeds the indexing limit")
    return total


def extract(name, data, limit, *, archive_limit=30_000_000):
    suffix = validate(name, data, limit, archive_limit=archive_limit)
    metadata = {"format": suffix[1:]}
    parts = []
    if suffix == ".pdf":
        with pymupdf.open(stream=data, filetype="pdf") as pdf:
            if pdf.needs_pass or len(pdf) > MAX_PAGES:
                raise DocumentError("Encrypted PDFs and PDFs over 300 pages are unsupported")
            metadata["pages"] = len(pdf)
            total = 0
            for page in pdf:
                body = page.get_text()
                total = checked_text_length(total, body)
                parts.append(Part(body, page.number + 1))
    elif suffix == ".docx":
        doc = Document(io.BytesIO(data))
        section = None
        buffer = []
        total = 0
        for paragraph in doc.paragraphs:
            if paragraph.style.name.startswith("Heading"):
                parts.append(Part("\n".join(buffer), section=section))
                section = paragraph.text[:200]
                buffer = []
            text = paragraph.text
            total = checked_text_length(total, text)
            buffer.append(text)
        for table in doc.tables:
            for row in table.rows:
                text = " | ".join(cell.text for cell in row.cells)
                total = checked_text_length(total, text)
                buffer.append(text)
        parts.append(Part("\n".join(buffer), section=section))
    else:
        body = data.decode("utf-8-sig")
        if len(body) > MAX_TEXT:
            raise DocumentError("Extracted text exceeds the indexing limit")
        if suffix == ".csv":
            reader = csv.reader(io.StringIO(body), strict=True)
            total = 0
            try:
                header = next(reader, [])
                for number, row in enumerate(reader, 2):
                    text = " | ".join(
                        f"{header[index] if index < len(header) else index + 1}: {value}"
                        for index, value in enumerate(row)
                    )
                    total = checked_text_length(total, text)
                    parts.append(Part(text, section=f"Row {number}"))
            except csv.Error as exc:
                raise DocumentError("Invalid or oversized CSV field") from exc
        elif suffix == ".md":
            parts = [
                Part(section, section=section.splitlines()[0][:200] if section.startswith("#") else None)
                for section in re.split(r"(?m)(?=^#{1,6} )", body)
                if section.strip()
            ]
        else:
            parts = [Part(body)]
    parts = [part for part in parts if part.body.strip()]
    if not parts:
        raise DocumentError(
            "PDF has no extractable text. OCR is required."
            if suffix == ".pdf"
            else "Document has no extractable text"
        )
    if sum(len(part.body) for part in parts) > MAX_TEXT:
        raise DocumentError("Extracted text exceeds the indexing limit")
    return parts, metadata


def token_count(text):
    # Conservative estimator covering punctuation, identifiers, and multibyte text.
    return sum(max(1, (len(match.encode("utf-8")) + 2) // 3) for match in re.findall(r"\w+|[^\w\s]", text))


def chunk(parts, size, overlap):
    for part in parts:
        words = [
            (match.start() + offset, match.start() + offset + len(value), token_count(value))
            for match in re.finditer(r"\S+", part.body)
            for offset in range(0, len(match[0]), 48)
            if (value := match[0][offset : offset + 48])
        ]
        start = end = count = 0
        while start < len(words):
            previous_start = start
            while end < len(words) and count + words[end][2] <= size:
                count += words[end][2]
                end += 1
            yield Part(part.body[words[start][0] : words[end - 1][1]], part.page, part.section), count
            if end == len(words):
                break
            start = end
            count = 0
            while start > previous_start + 1 and count + words[start - 1][2] <= overlap:
                start -= 1
                count += words[start][2]
