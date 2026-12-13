import pytest

from aic.config import load_config

SETTINGS = (
    "RENDER",
    "CORS_ORIGINS",
    "CORS_ORIGIN_REGEX",
    "APP_ENV",
    "DATABASE_URL",
    "STORAGE_BACKEND",
    "S3_BUCKET",
    "TRUST_PROXY",
    "MAIL_ASYNC",
)
POSTGRES = "postgres://user:password@db.example.com/aic"


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    for name in SETTINGS:
        monkeypatch.delenv(name, raising=False)


def test_local_defaults():
    config = load_config()
    assert config["APP_ENV"] == "development"
    assert config["TRUST_PROXY"] is False
    assert config["MAIL_ASYNC"] is True


def test_render_defaults(monkeypatch):
    monkeypatch.setenv("RENDER", "true")
    config = load_config()
    assert config["APP_ENV"] == "production"
    assert config["TRUST_PROXY"] is True
    assert config["MAIL_ASYNC"] is True


def test_postgres_keeps_uploads_in_the_database_by_default(monkeypatch):
    monkeypatch.setenv("RENDER", "true")
    monkeypatch.setenv("DATABASE_URL", POSTGRES)
    config = load_config()
    assert config["DATABASE_URL"].startswith("postgresql+psycopg://")
    assert config["STORAGE_BACKEND"] == "database"


def test_mail_async_can_be_turned_off(monkeypatch):
    monkeypatch.setenv("MAIL_ASYNC", "false")
    assert load_config()["MAIL_ASYNC"] is False


def test_cors_defaults_to_local_development_only():
    config = load_config()
    assert config["CORS_ORIGINS"] == ["http://localhost:5173", "http://127.0.0.1:5173"]
    assert config["CORS_ORIGIN_REGEX"] == ""


def test_cors_origins_from_environment(monkeypatch):
    monkeypatch.setenv("CORS_ORIGINS", "https://aic-portal.netlify.app, http://localhost:5173")
    assert load_config()["CORS_ORIGINS"] == ["https://aic-portal.netlify.app", "http://localhost:5173"]
