import pytest
from sqlalchemy import create_engine

from tests.pg_test_schema import drop_pg_test_schema


@pytest.mark.parametrize(
    ("url", "confirmation"),
    [
        ("postgresql://user@localhost/production", "production"),
        ("postgresql://user@localhost/branchwise_test", ""),
        ("postgresql://user@localhost/branchwise_test", "other_test"),
        ("postgresql://user@remote.example/branchwise_test", "branchwise_test"),
        ("postgresql://user@/branchwise_test", "branchwise_test"),
        ("postgresql://user@/branchwise_test?host=remote.example", "branchwise_test"),
        ("postgresql://user@localhost/branchwise_test?host=remote.example", "branchwise_test"),
        ("postgresql://user@localhost/branchwise_test?hostaddr=192.0.2.1", "branchwise_test"),
        ("postgresql://user@localhost/branchwise_test?dbname=production", "branchwise_test"),
    ],
)
def test_schema_reset_rejects_unsafe_target_before_connecting(monkeypatch, url, confirmation):
    monkeypatch.setenv("BRANCHWISE_TEST_DATABASE_CONFIRM", confirmation)
    engine = create_engine(url)
    with pytest.raises(RuntimeError, match="Refusing to reset"):
        drop_pg_test_schema(engine)
