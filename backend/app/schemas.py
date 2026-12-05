from uuid import UUID

from pydantic import BaseModel, Field, model_validator


class Retrieval(BaseModel):
    top_k: int = Field(6, ge=1, le=20)
    semantic_weight: float = Field(0.65, ge=0, le=1)
    keyword_weight: float = Field(0.35, ge=0, le=1)
    threshold: float = Field(0.25, ge=-1, le=1)
    rerank: bool = False
    context_budget: int = Field(2200, ge=256, le=3200)
    chunk_size: int = Field(384, ge=128, le=768)
    chunk_overlap: int = Field(48, ge=0, le=192)

    @model_validator(mode="after")
    def validate_weights_and_overlap(self):
        if self.semantic_weight + self.keyword_weight <= 0:
            raise ValueError("At least one retrieval weight must be positive")
        if self.chunk_overlap >= self.chunk_size:
            raise ValueError("Overlap must be smaller than chunk size")
        return self


class Credentials(BaseModel):
    email: str = Field(min_length=3, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    password: str = Field(min_length=12, max_length=128)


class KnowledgeBase(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str = Field("", max_length=2000)


class Title(BaseModel):
    title: str = Field(min_length=1, max_length=100)


class Conversation(Title):
    kb_id: UUID
    document_id: UUID | None = None


class Query(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    document_id: UUID | None = None
    retrieval: Retrieval | None = None


class Generation(Query):
    model: str | None = Field(None, max_length=64)
    prompt_version: int = Field(1, ge=1)
    temperature: float = Field(0.1, ge=0, le=1)
    max_tokens: int | None = Field(None, ge=32, le=1024)


class Preferences(BaseModel):
    model: str | None = Field(None, max_length=64)
    theme: str = Field("light", pattern="^(light|dark)$")
    prompt_version: int = Field(1, ge=1)
    temperature: float = Field(0.1, ge=0, le=1)
    max_tokens: int = Field(512, ge=32, le=1024)


class EvaluationQuestion(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    expected: str = Field(min_length=1, max_length=4000)
    documents: list[UUID] = Field(default_factory=list, max_length=30)


class Dataset(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    questions: list[EvaluationQuestion] = Field(min_length=1, max_length=100)


class EvaluationRun(BaseModel):
    kb_id: UUID
    model: str | None = Field(None, max_length=64)
    retrieval: Retrieval | None = None
