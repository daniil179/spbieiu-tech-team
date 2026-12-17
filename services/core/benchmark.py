"""Измерения тестового SQLite-режима через HTTP TestClient (НЕ PostgreSQL)."""
import os
import statistics
import time
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)
for path in ('/health', '/openapi.json'):
    timings=[]
    for i in range(100):
        start=time.perf_counter()
        response=client.get(path)
        response.raise_for_status()
        timings.append((time.perf_counter()-start)*1000)
    print(f'{path}: n=100; mean={statistics.mean(timings):.2f}ms; median={statistics.median(timings):.2f}ms; p95={sorted(timings)[94]:.2f}ms')
