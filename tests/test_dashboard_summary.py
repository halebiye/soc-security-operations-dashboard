from datetime import datetime, timedelta

from app.storage import BUCKET_SECONDS, MAX_BUCKETS, Repository


def bucket_times(summary):
    return [datetime.fromisoformat(row["timestamp"]) for row in summary["events_over_time"]]


def test_demo_timeline_uses_contiguous_15_minute_buckets(client, headers):
    client.post("/api/demo", headers=headers)
    summary = client.get("/api/dashboard").json()
    times = bucket_times(summary)
    assert summary["bucket_seconds"] == 900
    assert times[0].isoformat() == "2026-10-01T06:00:00+00:00"
    assert {later - earlier for earlier, later in zip(times, times[1:])} == {timedelta(minutes=15)}
    # The synthetic volume spike at 13:05 must be visible in its own bucket.
    peak = max(summary["events_over_time"], key=lambda row: row["success"] + row["failure"])
    assert datetime.fromisoformat(peak["timestamp"]).strftime("%H:%M") == "13:00"
    assert (peak["success"], peak["failure"]) == (27, 24)


def test_events_on_a_bucket_edge_belong_to_the_later_bucket(tmp_path, config, make_event):
    repository = Repository(tmp_path / "edge.sqlite3")
    repository.initialize()
    repository.ingest([make_event(0), make_event(899), make_event(900)], "edge.json", config)
    assert [row["failure"] for row in repository.summary()["events_over_time"]] == [2, 1]


def test_long_ranges_widen_buckets_without_losing_events(tmp_path, config, make_event):
    repository = Repository(tmp_path / "long.sqlite3")
    repository.initialize()
    repository.ingest([make_event(0), make_event(30 * 86400)], "long.json", config)
    summary = repository.summary()
    assert summary["bucket_seconds"] > BUCKET_SECONDS
    assert summary["bucket_seconds"] % BUCKET_SECONDS == 0
    assert len(summary["events_over_time"]) <= MAX_BUCKETS + 1
    assert sum(row["failure"] for row in summary["events_over_time"]) == 2


def test_alerts_by_rule_matches_the_stored_alerts(client, headers):
    assert client.get("/api/dashboard").json()["alerts_by_rule"] == []
    client.post("/api/demo", headers=headers)
    summary = client.get("/api/dashboard").json()
    counts = {row["label"]: row["count"] for row in summary["alerts_by_rule"]}
    assert counts == {
        "SOC-001": 7,
        "SOC-002": 2,
        "SOC-003": 3,
        "SOC-004": 2,
        "SOC-005": 2,
        "SOC-006": 1,
        "SOC-007": 1,
    }
    assert sum(counts.values()) == summary["total_alerts"]
