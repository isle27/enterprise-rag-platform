import re
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

FREE_MODEL = re.compile(r"[a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*:free", re.ASCII)
DNS_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(Path(__file__).resolve().parents[2] / ".env", ".env"),
        extra="ignore",
        hide_input_in_errors=True,
    )
    database_url: SecretStr | None = None
    app_secret_key: SecretStr | None = None
    app_env: Literal["development", "production"] = "development"
    app_origin: str = "http://localhost:5173"
    app_custom_origin: str | None = None
    app_allow_registration: bool = True
    port: int = Field(default=10000, ge=1024, le=65535)
    openrouter_api_key: SecretStr | None = None
    openrouter_primary_model: str = "baidu/ernie-5.5-flash-preview:free"
    openrouter_fallback_model: str = "nvidia/nemotron-3.5-super-vl:free"
    openrouter_daily_requests: int = Field(40, ge=1, le=50)
    openrouter_user_daily_requests: int = Field(10, ge=1, le=50)
    max_upload_bytes: int = Field(4 * 1024 * 1024, ge=1024, le=8 * 1024 * 1024)
    max_owner_upload_bytes: int = Field(16 * 1024 * 1024, ge=1024)
    context_window: int = 4096
    output_tokens: int = 768
    archive_limit: int = 12_000_000

    @field_validator("app_env", mode="before")
    @classmethod
    def normalize_environment(cls, value):
        return value.strip() if isinstance(value, str) else value

    @model_validator(mode="after")
    def validate_configuration(self):
        if self.production:
            self.app_origin = https_origin(self.app_origin, "APP_ORIGIN")
            if "app_allow_registration" not in self.model_fields_set:
                self.app_allow_registration = False
            if self.port in {18012, 18013, 19099}:
                raise ValueError("PORT must not use a reserved Render port")
        else:
            origin = self.app_origin.strip().removesuffix("/")
            if (
                not re.fullmatch(r"http://(?:localhost|127\.0\.0\.1):[1-9][0-9]{0,4}", origin)
                or int(origin.rsplit(":", 1)[1]) > 65535
            ):
                raise ValueError("APP_ORIGIN must be a local HTTP origin with an explicit frontend port")
            self.app_origin = origin
        if self.app_custom_origin and self.app_custom_origin.strip():
            self.app_custom_origin = https_origin(self.app_custom_origin, "APP_CUSTOM_ORIGIN")
        else:
            self.app_custom_origin = None
        if self.database_url is not None or self.production:
            database_url(self.database_url)
        if self.app_secret_key is not None or self.production:
            if not self.app_secret_key or len(self.app_secret_key.get_secret_value()) < 32:
                raise ValueError("APP_SECRET_KEY must contain at least 32 characters")
        secret = self.openrouter_api_key.get_secret_value().strip() if self.openrouter_api_key else ""
        if not secret and self.production:
            raise ValueError("OPENROUTER_API_KEY is required in production")
        if secret and not re.fullmatch(r"sk-or-v1-[A-Za-z0-9_-]{24,}", secret):
            raise ValueError("OPENROUTER_API_KEY must be an OpenRouter key starting with sk-or-v1-")
        self.openrouter_api_key = SecretStr(secret) if secret else None
        for field in ("openrouter_primary_model", "openrouter_fallback_model"):
            model = getattr(self, field).strip()
            if len(model) > 64 or not FREE_MODEL.fullmatch(model):
                raise ValueError(f"{field.upper()} must have the format organization/model:free")
            setattr(self, field, model)
        if self.openrouter_primary_model == self.openrouter_fallback_model:
            raise ValueError("OPENROUTER_FALLBACK_MODEL must differ from OPENROUTER_PRIMARY_MODEL")
        return self

    @property
    def production(self):
        return self.app_env == "production"

    @property
    def origins(self):
        return [self.app_origin, *([self.app_custom_origin] if self.app_custom_origin else [])]

    @property
    def generation_model(self):
        return self.openrouter_primary_model

    @property
    def models(self):
        return {self.openrouter_primary_model, self.openrouter_fallback_model}


def https_origin(value, variable):
    try:
        value = value.strip()
        origin = urlsplit(value)
        host = origin.hostname
        if (
            origin.scheme == "https"
            and host
            and "." in host
            and len(host) <= 253
            and all(DNS_LABEL.fullmatch(label) for label in host.split("."))
            and not re.fullmatch(r"[0-9.]+", host)
            and origin.username is None
            and origin.password is None
            and origin.port in (None, 443)
            and value.lower() in {f"https://{host}{suffix}" for suffix in ("", "/", ":443", ":443/")}
        ):
            return f"https://{host}"
    except ValueError:
        pass
    raise ValueError(f"{variable} must be an HTTPS DNS origin without credentials, query or path")


def database_url(secret):
    raw = secret.get_secret_value().strip() if secret else ""
    if not raw:
        raise ValueError("DATABASE_URL is missing. Set it to the Neon PostgreSQL URI")
    if raw.lower().startswith("psql "):
        raise ValueError("DATABASE_URL must contain the URI only. Remove the psql command and its quotes")
    if raw.startswith(('"', "'")) or raw.endswith(('"', "'")):
        raise ValueError("DATABASE_URL must contain the URI without literal surrounding quotes")
    try:
        url = make_url(raw)
    except (ArgumentError, TypeError, ValueError):
        url = None
    if (
        not url
        or url.drivername not in {"postgresql", "postgresql+psycopg"}
        or not (url.host or "").endswith(".neon.tech")
        or url.port not in {None, 5432}
        or not url.database
        or not url.username
        or not url.password
        or any(char.isspace() for char in raw)
        or {"host", "hostaddr", "service", "servicefile"} & url.query.keys()
    ):
        raise ValueError(
            "DATABASE_URL must be a Neon PostgreSQL URI with user, encoded password, host and database"
        )
    if url.query.get("sslmode", "require") not in {"require", "verify-ca", "verify-full"}:
        raise ValueError("DATABASE_URL sslmode must be require, verify-ca or verify-full")
    return url


@lru_cache
def settings() -> Settings:
    return Settings()
